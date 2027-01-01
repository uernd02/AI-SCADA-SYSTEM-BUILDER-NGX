"""Unit & integration tests for WebStudioChannel, social stubs, and ChannelGateway.

Includes regression tests for CRIT-2 (WebStudioChannel ignores untrusted role/is_admin
and requires verified_actor), HIGH-5 (authoritative pid, fail-closed missing pairing_secret,
channel-derived thread_id, enforced GenericWebhookChannel HMAC signature verification),
and MED-10 (bounded LRU _outbound_log).
"""

from __future__ import annotations

import hashlib
import hmac

import pytest

from design_agent.channels import (
    ChannelAuthError,
    ChannelDisabledError,
    ChannelGateway,
    ChannelNotFoundError,
    GenericWebhookChannel,
    MessengerChannel,
    TelegramChannel,
    WebStudioChannel,
    WhatsAppChannel,
)
from design_agent.domain.contracts import ActorContext
from design_agent.ports.protocol_port import ChannelPort


@pytest.mark.asyncio
async def test_crit2_web_studio_never_trusts_payload_privileges_and_uses_verified_actor() -> None:
    gw = ChannelGateway.create_default()
    channels = {c["channel_id"]: c for c in gw.list_channels()}
    assert channels["web_studio"]["enabled"] is True
    assert channels["telegram"]["enabled"] is False
    assert channels["whatsapp"]["enabled"] is False
    assert channels["messenger"]["enabled"] is False
    assert channels["webhook"]["enabled"] is False

    # CRIT-2: Untrusted payload trying to escalate to admin MUST fail closed to anonymous/viewer!
    untrusted_env = gw.normalize_inbound(
        "web_studio",
        {
            "thread_id": "thr_ui_1",
            "prompt": "Delete all scenes",
            "actor": {"actor": "attacker", "role": "admin", "is_admin": True},
            "role": "admin",
            "is_admin": True,
            "project_id": "proj_hvac",
        },
    )
    assert untrusted_env.actor.actor == "anonymous"
    assert untrusted_env.actor.role == "viewer"
    assert untrusted_env.actor.is_admin is False
    assert untrusted_env.actor.channel == "web_studio"

    # Authenticated server transport passes verified_actor -> honored safely
    verified = ActorContext(actor="riya", role="engineer", is_admin=False, project_id="proj_verified")
    trusted_env = gw.normalize_inbound(
        "web_studio",
        {
            "thread_id": "thr_ui_2",
            "prompt": "Build cooling tower HMI layout",
            "role": "admin",
            "is_admin": True,
            "project_id": "proj_spoofed",
            "scene_id": "scn_ct",
        },
        verified_actor=verified,
    )
    assert trusted_env.actor.actor == "riya"
    assert trusted_env.actor.role == "engineer"
    assert trusted_env.actor.is_admin is False
    assert trusted_env.actor.project_id == "proj_verified"

    out = await gw.send_outbound(
        "web_studio",
        "thr_ui_2",
        {"sk-outkey123456": "Preview ready with key sk-shouldredact12345"},
    )
    assert out["ok"] is True
    web_ch = gw.get("web_studio")
    assert isinstance(web_ch, WebStudioChannel)
    history = web_ch.get_outbound_history("thr_ui_2")
    assert len(history) == 1
    assert "sk-shouldredact12345" not in str(history[0])
    assert "sk-outkey123456" not in str(history[0])

    # Disabled social channels fail closed
    with pytest.raises(ChannelDisabledError):
        gw.normalize_inbound("telegram", {"message": {"text": "hi"}})

    with pytest.raises(ChannelNotFoundError):
        gw.normalize_inbound("slack_unknown", {"text": "hi"})


@pytest.mark.asyncio
async def test_med10_web_studio_outbound_log_bounded_lru() -> None:
    """MED-10: WebStudioChannel caps entries per thread and evicts oldest threads via LRU."""
    ch = WebStudioChannel(max_entries_per_thread=3, max_threads=2)

    for i in range(5):
        await ch.send_outbound("thr_a", {"seq": i})
    hist_a = ch.get_outbound_history("thr_a")
    assert [entry["payload"]["seq"] for entry in hist_a] == [2, 3, 4]

    await ch.send_outbound("thr_b", {"seq": 10})
    # Touch thr_a so thr_b becomes least-recently-used
    await ch.send_outbound("thr_a", {"seq": 5})
    # Adding thr_c evicts thr_b
    await ch.send_outbound("thr_c", {"seq": 20})

    assert len(ch.get_outbound_history("thr_b")) == 0
    assert len(ch.get_outbound_history("thr_a")) == 3
    assert len(ch.get_outbound_history("thr_c")) == 1


@pytest.mark.asyncio
async def test_high5_social_channels_strict_pairing_pid_thread_id_and_webhook_hmac() -> None:
    """HIGH-5 regression tests: authoritative pid, fail-closed missing secret, derived thread_id, webhook HMAC."""
    secret = "unit-test-pairing-secret-key"

    # 1. Fail CLOSED when require_pairing=True and pairing_secret is missing/empty
    unconfigured_tg = TelegramChannel(enabled=True, pairing_secret=None, require_pairing=True)
    with pytest.raises(ChannelAuthError, match="pairing_secret is not configured"):
        unconfigured_tg.normalize_inbound(
            {"message": {"chat": {"id": 7}, "from": {"username": "ops"}, "text": "Status?"}}
        )

    tg = TelegramChannel(enabled=True, pairing_secret=secret)
    wa = WhatsAppChannel(enabled=True, pairing_secret=secret)
    ms = MessengerChannel(enabled=True, pairing_secret=secret)
    wh = GenericWebhookChannel(
        enabled=True,
        pairing_secret=secret,
        webhook_secret="wh-hmac-secret",
        require_signature=True,
    )

    for ch in (tg, wa, ms, wh):
        assert isinstance(ch, ChannelPort)

    # 2. Missing pairing token fails closed
    with pytest.raises(ChannelAuthError):
        tg.normalize_inbound({"message": {"chat": {"id": 42}, "from": {"username": "ops"}, "text": "Status?"}})

    # 3. Authoritative claims["pid"] cannot be overridden by payload project_id
    tg_token = tg.issue_pairing_token(actor="ops_lead", role="operator", project_id="proj_pump")
    with pytest.raises(ChannelAuthError, match="cannot override project_id"):
        tg.normalize_inbound(
            {
                "pairing_token": tg_token,
                "project_id": "proj_other_plant",
                "message": {"chat": {"id": 42}, "from": {"username": "ops"}, "text": "Spoof project"},
            }
        )

    # 4. Untrusted raw_payload["thread_id"] is IGNORED; thread_id is derived strictly from chat/sender ID
    tg_env = tg.normalize_inbound(
        {
            "pairing_token": tg_token,
            "thread_id": "thr_hijacked_admin_thread",
            "update_id": 1001,
            "message": {"chat": {"id": 42}, "from": {"username": "ops"}, "text": "Draft pump faceplate"},
        }
    )
    assert tg_env.actor.actor == "ops_lead"
    assert tg_env.actor.role == "operator"
    assert tg_env.actor.project_id == "proj_pump"
    assert tg_env.thread_id == "tg_42"

    # Cross-channel token replay is rejected
    with pytest.raises(ChannelAuthError):
        wa.normalize_inbound({"pairing_token": tg_token, "from": "15551234", "text": "Hello"})

    # WhatsApp derived thread_id ignores raw_payload["thread_id"]
    wa_token = wa.issue_pairing_token(actor="field_eng", role="engineer")
    wa_env = wa.normalize_inbound(
        {
            "pairing_token": wa_token,
            "thread_id": "thr_hijacked",
            "entry": [
                {
                    "changes": [
                        {
                            "value": {
                                "messages": [
                                    {"id": "wamid.1", "from": "15550001111", "text": {"body": "Check VFD alarms"}}
                                ]
                            }
                        }
                    ]
                }
            ],
        }
    )
    assert wa_env.prompt == "Check VFD alarms"
    assert wa_env.thread_id == "wa_15550001111"

    # Messenger derived thread_id ignores raw_payload["thread_id"]
    ms_token = ms.issue_pairing_token(actor="plant_mgr", role="viewer")
    ms_env = ms.normalize_inbound(
        {
            "pairing_token": ms_token,
            "thread_id": "thr_hijacked",
            "entry": [{"messaging": [{"sender": {"id": "psid_99"}, "message": {"mid": "m1", "text": "Summary?"}}]}],
        }
    )
    assert ms_env.thread_id == "msg_psid_99"

    # 5. GenericWebhookChannel enforces HMAC-SHA256 signature inside normalize_inbound()
    wh_token = wh.issue_pairing_token(actor="ci_bot", role="engineer", project_id="proj_ci")
    raw_body = b'{"prompt":"Run layout review"}'
    good_sig = "sha256=" + hmac.new(b"wh-hmac-secret", raw_body, hashlib.sha256).hexdigest()

    # Missing signature raises ChannelAuthError
    with pytest.raises(ChannelAuthError):
        wh.normalize_inbound({"prompt": "Run layout review", "pairing_token": wh_token})

    # Invalid signature raises ChannelAuthError
    with pytest.raises(ChannelAuthError):
        wh.normalize_inbound(
            {"prompt": "Run layout review", "pairing_token": wh_token},
            raw_body=raw_body,
            signature="sha256=deadbeef",
        )

    # Valid signature + valid pairing token succeeds & ignores untrusted thread_id
    wh_env = wh.normalize_inbound(
        {"prompt": "Run layout review", "pairing_token": wh_token, "thread_id": "thr_spoofed"},
        raw_body=raw_body,
        signature=good_sig,
    )
    assert wh_env.actor.actor == "ci_bot"
    assert wh_env.actor.project_id == "proj_ci"
    assert wh_env.thread_id == "wh_ci_bot"

    # Fail closed if require_signature=True and webhook_secret is missing
    no_secret_wh = GenericWebhookChannel(enabled=True, pairing_secret=secret, webhook_secret=None, require_signature=True)
    with pytest.raises(ChannelAuthError, match="webhook_secret is not configured"):
        no_secret_wh.normalize_inbound({"prompt": "hi", "pairing_token": wh_token})

    # Disabled stub outbound returns ok=False cleanly
    disabled_tg = TelegramChannel(enabled=False)
    res = await disabled_tg.send_outbound("tg_42", {"text": "hello"})
    assert res["ok"] is False
    assert res["enabled"] is False
