// NGX AutoComm bounded OPC UA address-space browser.
export const defaultOpcUaDiscoveryLimits = {
    maxDepth: 12,
    maxNodes: 5000,
    maxTags: 500,
    timeoutMs: 60_000,
    browsePageSize: 100,
    batchSize: 10,
};
/** Browses only published Objects and reads node metadata. No values, writes or methods. */
export async function discoverOpcUaNodes(session, request, signal, supplied = {}) {
    const sdk = await import("node-opcua");
    signal.throwIfAborted();
    const limits = { ...defaultOpcUaDiscoveryLimits };
    const caps = {
        maxDepth: [0, 32],
        maxNodes: [1, 10000],
        maxTags: [1, 1000],
        timeoutMs: [50, 120000],
        browsePageSize: [1, 1000],
        batchSize: [1, 50],
    };
    for (const key of Object.keys(limits)) {
        const value = supplied[key];
        if (value !== undefined && Number.isFinite(value))
            limits[key] = Math.max(caps[key][0], Math.min(caps[key][1], Math.floor(value)));
    }
    const deadline = AbortSignal.timeout(limits.timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);
    const call = (work) => {
        combined.throwIfAborted();
        return request(work, combined);
    };
    const nodes = [];
    const warnings = [];
    const note = (message) => {
        if (!warnings.includes(message) && warnings.length < 40)
            warnings.push(message);
    };
    let truncated = false;
    let stopBrowsing = false;
    const skipped = {
        unreadable: 0,
        nonScalar: 0,
        unsupported: 0,
        metadata: 0,
        remote: 0,
    };
    // Standard system roots are not device process values. Custom published
    // roots, namespace-zero user references and datatype ancestry remain valid.
    const systemRoots = new Set([
        sdk.ObjectIds.Server,
        sdk.ObjectIds.Aliases,
        sdk.ObjectIds.Locations,
    ]);
    const activePoints = new Map();
    const oldPageSize = session.requestedMaxReferencesPerNode;
    session.requestedMaxReferencesPerNode = limits.browsePageSize;
    let namespaces = [];
    const nodeId = (value) => {
        if (value.serverIndex) {
            skipped.remote++;
            return undefined;
        }
        let namespace = value.namespace;
        if (value.namespaceUri) {
            namespace = namespaces.indexOf(value.namespaceUri);
            if (namespace < 0) {
                skipped.remote++;
                return undefined;
            }
        }
        return new sdk.NodeId(value.identifierType, value.value, namespace);
    };
    const pointKey = (point) => point.toString("base64");
    const browseBatch = async (descriptions) => {
        try {
            return await call(() => session.browse(descriptions));
        }
        catch (error) {
            if (descriptions.length > 1 &&
                /BadTooManyOperations/i.test(String(error))) {
                const middle = Math.ceil(descriptions.length / 2);
                return [
                    ...(await browseBatch(descriptions.slice(0, middle))),
                    ...(await browseBatch(descriptions.slice(middle))),
                ];
            }
            throw error;
        }
    };
    const nextBatch = async (points) => {
        try {
            return await call(() => session.browseNext(points, false));
        }
        catch (error) {
            if (points.length > 1 && /BadTooManyOperations/i.test(String(error))) {
                const middle = Math.ceil(points.length / 2);
                return [
                    ...(await nextBatch(points.slice(0, middle))),
                    ...(await nextBatch(points.slice(middle))),
                ];
            }
            throw error;
        }
    };
    // Preserve each continuation until its successor has actually been received.
    // Any remaining points are explicitly released in finally (session teardown
    // also releases them if cancellation has already closed the connection).
    const browse = async (descriptions, accept, stopped) => {
        const first = await browseBatch(descriptions);
        if (first.length !== descriptions.length)
            throw new Error("OPC UA browse result count differs from request");
        let pages = [];
        const collect = (results, indices) => {
            const next = [];
            results.forEach((result, index) => {
                if (!result.statusCode.isGood()) {
                    note(`Browse skipped a branch: ${result.statusCode.toString()}`);
                    return;
                }
                const point = result.continuationPoint;
                if (point?.length) {
                    activePoints.set(pointKey(point), point);
                    next.push({ point, index: indices[index] });
                }
                if (!stopped())
                    accept(result.references ?? [], indices[index]);
            });
            pages = next;
        };
        collect(first, descriptions.map((_item, i) => i));
        while (pages.length && !stopped()) {
            const current = pages;
            const results = await nextBatch(current.map((p) => p.point));
            if (results.length !== current.length)
                throw new Error("OPC UA browseNext result count differs from request");
            for (const page of current)
                activePoints.delete(pointKey(page.point));
            collect(results, current.map((page) => page.index));
        }
    };
    const nativeTypes = new Map([
        [1, "Boolean"],
        [4, "Int16"],
        [5, "UInt16"],
        [6, "Int32"],
        [7, "UInt32"],
        [10, "Float"],
        [11, "Double"],
    ]);
    const typeCache = new Map();
    const scalarType = (start) => {
        const key = start.toString();
        let cached = typeCache.get(key);
        if (cached)
            return cached;
        cached = (async () => {
            const queue = [{ id: start, depth: 0 }];
            const seen = new Set();
            while (queue.length && seen.size < 32) {
                const item = queue.shift();
                const key = item.id.toString();
                if (seen.has(key))
                    continue;
                seen.add(key);
                if (item.id.namespace === 0 &&
                    item.id.identifierType === sdk.NodeIdType.NUMERIC) {
                    const identifier = Number(item.id.value);
                    const native = nativeTypes.get(identifier);
                    if (native)
                        return native;
                    // Only built-in IDs terminate the search. Namespace zero also owns
                    // standard derived types (for example Duration -> Double); resolve
                    // those through the same bounded actual HasSubtype ancestry.
                    if (identifier >= 0 && identifier <= 25)
                        return undefined;
                }
                if (item.depth >= 8)
                    continue;
                await browse([
                    {
                        nodeId: item.id,
                        referenceTypeId: "HasSubtype",
                        browseDirection: sdk.BrowseDirection.Inverse,
                        includeSubtypes: false,
                        nodeClassMask: sdk.NodeClass.DataType,
                        resultMask: 63,
                    },
                ], (references) => {
                    for (const reference of references) {
                        const id = nodeId(reference.nodeId);
                        if (id)
                            queue.push({ id, depth: item.depth + 1 });
                    }
                }, () => false);
            }
            return undefined;
        })();
        typeCache.set(key, cached);
        return cached;
    };
    const readBatch = async (items) => {
        try {
            return await call(() => session.read(items));
        }
        catch (error) {
            if (items.length > 1 && /BadTooManyOperations/i.test(String(error))) {
                const middle = Math.ceil(items.length / 2);
                return [
                    ...(await readBatch(items.slice(0, middle))),
                    ...(await readBatch(items.slice(middle))),
                ];
            }
            throw error;
        }
    };
    try {
        namespaces = await call(() => session.readNamespaceArray());
        const objects = sdk.resolveNodeId("ObjectsFolder");
        const siemensNamespace = namespaces.indexOf("http://www.siemens.com/simatic-s7-opcua");
        let foundInterfaces = false;
        const pending = [{ id: objects, depth: 0, path: "" }];
        const visited = new Set([objects.toString()]);
        while (pending.length && !stopBrowsing && nodes.length < limits.maxTags) {
            const parents = pending.splice(0, limits.batchSize);
            const variables = [];
            await browse(parents.map((item) => ({
                nodeId: item.id,
                referenceTypeId: "HierarchicalReferences",
                browseDirection: sdk.BrowseDirection.Forward,
                includeSubtypes: true,
                nodeClassMask: sdk.NodeClass.Object | sdk.NodeClass.Variable | sdk.NodeClass.View,
                resultMask: 63,
            })), (references, parentIndex) => {
                for (const reference of references) {
                    const id = nodeId(reference.nodeId);
                    const parent = parents[parentIndex];
                    const name = reference.browseName.name;
                    // TIA publishes its engineered interfaces alongside the CPU's general DB tree.
                    if (siemensNamespace >= 0 && parent.depth === 0) {
                        if (id?.namespace !== siemensNamespace || name !== "ServerInterfaces") continue;
                        foundInterfaces = true;
                    }
                    if (!id ||
                        (id.namespace === 0 &&
                            id.identifierType === sdk.NodeIdType.NUMERIC &&
                            systemRoots.has(Number(id.value))))
                        continue;
                    const key = id.toString();
                    if (visited.has(key))
                        continue;
                    const depth = parents[parentIndex].depth + 1;
                    if (depth > limits.maxDepth) {
                        truncated = true;
                        note(`Discovery reached its depth limit (${limits.maxDepth}); deeper published nodes were not inspected.`);
                        continue;
                    }
                    if (visited.size >= limits.maxNodes) {
                        truncated = stopBrowsing = true;
                        note(`Discovery reached its node limit (${limits.maxNodes}).`);
                        break;
                    }
                    visited.add(key);
                    const path = siemensNamespace < 0 ? "" : parent.path ? parent.path + " / " + name : name;
                    pending.push({ id, depth, path });
                    if (reference.nodeClass === sdk.NodeClass.Variable)
                        variables.push({
                            id,
                            interfacePath: siemensNamespace >= 0 ? path : undefined,
                            displayName: reference.displayName.text ??
                                reference.browseName.name ??
                                key,
                        });
                }
            }, () => stopBrowsing || nodes.length >= limits.maxTags);
            for (let offset = 0; offset < variables.length && nodes.length < limits.maxTags; offset += limits.batchSize) {
                const batch = variables.slice(offset, offset + limits.batchSize);
                const attributes = await readBatch(batch.flatMap((variable) => [
                    sdk.AttributeIds.DataType,
                    sdk.AttributeIds.ValueRank,
                    sdk.AttributeIds.UserAccessLevel,
                    sdk.AttributeIds.DisplayName,
                ].map((attributeId) => ({ nodeId: variable.id, attributeId }))));
                if (attributes.length !== batch.length * 4)
                    throw new Error("OPC UA metadata result count differs from request");
                for (let i = 0; i < batch.length && nodes.length < limits.maxTags; i++) {
                    const [type, rank, access, display] = attributes.slice(i * 4, i * 4 + 4);
                    if (![type, rank, access].every((v) => v.statusCode.isGood())) {
                        skipped.metadata++;
                        continue;
                    }
                    const isArray = supplied.includeArrays === true && rank.value.value === 1;
                    if (!isArray && rank.value.value !== -1) {
                        skipped.nonScalar++;
                        continue;
                    }
                    const accessBits = access.value.value;
                    if (typeof accessBits !== "number" || !(accessBits & 1)) {
                        skipped.unreadable++;
                        continue;
                    }
                    const typeId = type.value.value;
                    if (!typeId || typeof typeId.toString !== "function") {
                        skipped.metadata++;
                        continue;
                    }
                    const dataType = await scalarType(typeId);
                    if (!dataType) {
                        skipped.unsupported++;
                        continue;
                    }
                    const id = batch[i].id;
                    const namespaceUri = namespaces[id.namespace];
                    nodes.push({
                        nodeId: id.toString(),
                        ...(namespaceUri ? { namespaceUri } : {}),
                        displayName: batch[i].interfacePath ?? (display.statusCode.isGood() &&
                            typeof display.value.value?.text === "string"
                            ? display.value.value.text
                            : batch[i].displayName),
                        dataType,
                        ...(isArray ? {isArray:true} : {}),
                        serverReadAllowed: true,
                        serverWriteAllowed: !!(accessBits & 2),
                    });
                }
            }
            if (nodes.length >= limits.maxTags &&
                (pending.length || variables.length)) {
                truncated = true;
                note(`Discovery reached its tag limit (${limits.maxTags}); additional published nodes may exist.`);
            }
        }
        if (siemensNamespace >= 0 && !nodes.length)
            note(foundInterfaces ? "No supported readable variables were found under the PLC's ServerInterfaces folder." :
                "This SIMATIC endpoint did not expose the ServerInterfaces folder to this session.");
    }
    catch (error) {
        if (signal.aborted)
            throw error;
        if (deadline.aborted) {
            truncated = true;
            note(`Discovery reached its time limit (${limits.timeoutMs} ms); results are partial.`);
        }
        else
            throw error;
    }
    finally {
        session.requestedMaxReferencesPerNode = oldPageSize;
        if (activePoints.size) {
            try {
                await request(() => session.browseNext([...activePoints.values()], true), AbortSignal.timeout(1000));
            }
            catch {
                // A cancelled/closed session also releases its server continuation points.
            }
        }
    }
    if (skipped.unreadable)
        note(`Skipped ${skipped.unreadable} variable(s) without CurrentRead user permission.`);
    if (skipped.nonScalar)
        note(`Skipped ${skipped.nonScalar} non-scalar or indeterminate-rank variable(s).`);
    if (skipped.unsupported)
        note(`Skipped ${skipped.unsupported} variable(s) with unsupported scalar data types.`);
    if (skipped.metadata)
        note(`Skipped ${skipped.metadata} variable(s) whose required metadata was not readable.`);
    if (skipped.remote)
        note(`Skipped ${skipped.remote} external-server or unresolved-namespace reference(s).`);
    return { nodes, warnings, truncated };
}
