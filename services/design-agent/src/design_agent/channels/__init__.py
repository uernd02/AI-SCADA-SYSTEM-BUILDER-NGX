"""Omni-Channel Gateway package — Web Studio + Pluggable Social & Webhook Channels."""

from .gateway import ChannelDisabledError, ChannelGateway, ChannelNotFoundError
from .social_stubs import (
    ChannelAuthError,
    GenericWebhookChannel,
    MessengerChannel,
    TelegramChannel,
    WhatsAppChannel,
)
from .web_studio import WebStudioChannel

__all__ = [
    "ChannelAuthError",
    "ChannelDisabledError",
    "ChannelGateway",
    "ChannelNotFoundError",
    "GenericWebhookChannel",
    "MessengerChannel",
    "TelegramChannel",
    "WebStudioChannel",
    "WhatsAppChannel",
]
