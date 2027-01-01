// Exact NodeId validation from the NGX AutoComm reference.
export function opcuaNodeIdIssues(address) {
    const match = /^(?:ns=(\d+);)?([isgb])=(.+)$/.exec(address);
    if (!match || /[\x00-\x1f\x7f]/.test(address))
        return [
            "OPC UA NodeId must be an exact i=, s=, g= or b= identifier, optionally prefixed by ns=N; e.g. ns=2;s=Motor.Speed",
        ];
    const ns = Number(match[1] ?? 0), value = match[3], kind = match[2];
    if (ns > 65535 || !Number.isSafeInteger(ns))
        return ["OPC UA namespace index must be 0..65535"];
    if (kind === "i" &&
        (!/^\d+$/.test(value) ||
            Number(value) > 4294967295 ||
            (ns === 0 && Number(value) === 0)))
        return ["OPC UA numeric NodeId must be a non-null UInt32 identifier"];
    if (kind === "g" &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
        return ["OPC UA GUID NodeId is invalid"];
    if (kind === "b" &&
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))
        return ["OPC UA ByteString NodeId must contain base64"];
    return [];
}
export function matchesOpcUaNode(fields, node) {
    if (!fields?.nodeId) return false;
    if (!fields.namespaceUri) return fields.nodeId.replace(/^ns=0;/,'') === node.nodeId.replace(/^ns=0;/,'');
    return fields.namespaceUri === node.namespaceUri &&
        fields.nodeId.replace(/^ns=\d+;/,'') === node.nodeId.replace(/^ns=\d+;/,'');
}

export function allowsOpcUaNodeWrite(mapping,node) {
    return mapping.access !== 'read' && mapping.enabled !== false && mapping.type === node.type &&
        !node.isArray && mapping.scale === 1 && mapping.offset === 0;
}
