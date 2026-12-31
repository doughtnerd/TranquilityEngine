// The pages that hold a cluster coarser than they ask for are drawn again: run in a frame in which clusters came into
// memory or left it (`passes/virtual_shadows/clusters.rs`), after the boxes' own invalidation.

@group(0) @binding(1) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;

@compute @workgroup_size(64)
fn refresh(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
    let entry = itemOf(id, grid);
    if (entry < arrayLength(&pageTable) && (atomicLoad(&pageTable[entry].staticPage) & VSM_COARSE) != 0u) {
        atomicAnd(&pageTable[entry].staticPage, ~(VSM_VALID | VSM_COARSE));
    }
}
