# Independent commit graph

`graph_layout.py` computes the graph using Python's standard library. There is no
JVM, Java bridge, JAR, Maven download or installed IDE lookup. `git-client.js`
executes its source locally for layout requests; Git metadata requests continue
through `git_data.py`, including on remote machines.

## Contract

Input: topologically ordered commits `{id, parents, timestamp}` and reference heads.
IDs include repository identity. The engine preserves the supplied row order,
rejects duplicate IDs and backwards/self edges, and handles unloaded parents.

The JS model retains repository-qualified IDs. At the subprocess boundary,
`graphRequest()` assigns short string IDs in row order, with distinct IDs for
unloaded parents and only loaded heads. Returned rows map back through their
numeric ordinal. This keeps large multi-repository requests below argv limits
without changing drawing instructions or connecting identical hashes across repos.

Output: `{rows: [{id, elements}], width, engine}`. Elements retain the existing
node/edge position, other-row position, direction, colour, line style and arrow
fields. The native GPUI renderer owns pixels, theme, scrolling and interactions.

Path priorities are assigned iteratively, using ordered parent traversal and
heads in input order. Rows compact the routes crossing them; endpoint segments
connect through neighbouring row maps. Long edges (30+ rows) use the established
endpoint-arrow convention. Visible crossing intervals are bounded to 28 middle
rows per short edge or two endpoint rows per long edge, preventing quadratic
storage for very long edges. No recursion limit is imposed on long histories.

## Compatibility and provenance

The compatibility specification was informed by the prior Apache-2.0 IntelliJ
graph source and existing rendered output. This is a standalone implementation,
not a claim of clean-room provenance; retained attribution is in GRAPH-NOTICE.txt
and GRAPH-LICENSE.txt. No upstream executable code is loaded at runtime.

Migration baseline: `data/workbench-independent-graph-20261202/baseline.json.gz`.
It contains 513 captured graphs / 37,819 commit rows, including three anonymized
real multi-repository project histories and 500 synthetic DAGs.
The legacy runtime, migration capture utility, setup scripts and graph-specific
pre-migration backups have been deleted. The frozen baseline is sufficient for
verification; it contains data only and does not load any legacy executable code.

499 graphs match every drawing instruction, including all three real histories.
14 dense synthetic DAGs have lane-placement differences. The old pairwise ordering
has cycles for some combinations; JVM hash iteration changes some layouts between
otherwise identical invocations. The new implementation gives repeatable results
with deterministic input ordering. These exceptions are explicitly retained in
the parity suite and still undergo connectivity/colour/order validation. Exact
pixel parity for every possible DAG is not claimed.

Run `python3 -B graph_test.py` from the migration directory. The suite uses frozen
outputs, not Java, and separately checks topology, reciprocal edge segments,
long/missing-parent arrows, duplicate parents, invalid inputs, a 50,000-commit
history, and execution through the actual helper protocol. The UI/controller and
real-Git suites remain in `data/workbench-git-graph-20261201-222445/`.
