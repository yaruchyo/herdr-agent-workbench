"""Herdr commit graph layout. Python standard library; no Java or IDE runtime.

Compatibility rules informed by the Apache-2.0 IntelliJ graph implementation;
see GRAPH-LAYOUT.md and GRAPH-NOTICE.txt for provenance and scope.

The public boundary is the existing row-local drawing protocol. Input order is
already topological (children before parents). Path priorities, compact row
lanes, and neighbouring-row connections are computed separately, so a renderer
never needs access to Git or a particular graph library.
"""
from functools import cmp_to_key

ENGINE = 'Herdr native graph v1'
LONG_EDGE = 30


def layout(request):
    commits = request.get('commits', [])
    count = len(commits)
    if not count:
        return {'rows': [], 'width': 1, 'engine': ENGINE}
    indices = {}
    for row, commit in enumerate(commits):
        name = commit['id']
        if not isinstance(name, str) or name in indices:
            raise ValueError('Commit IDs must be unique strings')
        indices[name] = row

    parents, children = [[] for _ in commits], [[] for _ in commits]
    edges, outgoing, incoming = [], [[] for _ in commits], [[] for _ in commits]
    for row, commit in enumerate(commits):
        for name in dict.fromkeys(commit.get('parents', [])):
            target = indices.get(name)
            if target is not None and target <= row:
                raise ValueError('Commit input must be child-before-parent topological order')
            edge = len(edges)
            edges.append((row, target))
            outgoing[row].append(edge)
            if target is not None:
                parents[row].append(target)
                children[target].append(row)
                incoming[target].append(edge)

    # Reference heads and roots choose the traversal priority. A shared ancestor
    # keeps the first path's colour; later paths get a new priority/colour.
    heads = {indices[h] for h in request.get('heads', indices) if h in indices}
    heads.update(row for row in range(count) if not children[row])
    ranks = [0] * count
    colour = 1
    for head in sorted(heads):
        if ranks[head]:
            continue
        stack = [(head, 0)]
        ranks[head] = colour
        while stack:
            row, cursor = stack[-1]
            while cursor < len(parents[row]) and ranks[parents[row][cursor]]:
                cursor += 1
            if cursor == len(parents[row]):
                # Only newly visited terminal paths advance the colour sequence.
                if stack[-1][1] == 0:
                    colour += 1
                stack.pop()
                continue
            target = parents[row][cursor]
            stack[-1] = (row, cursor + 1)
            ranks[target] = colour
            stack.append((target, 0))

    # Element identities: nodes are negative; edge IDs are zero-based.
    def node(row):
        return -row - 1

    def edge_colour(edge):
        start, end = edges[edge]
        return ranks[start] if end is None else max(ranks[start], ranks[end])

    def against_node(edge, row):
        start, end = edges[edge]
        difference = edge_colour(edge) - ranks[row]
        return difference or (start - row if end is not None else 0)

    def compare(a, b):
        if a < 0:
            return ranks[-a-1] - ranks[-b-1] if b < 0 else -against_node(b, -a-1)
        if b < 0:
            return against_node(a, -b-1)
        a_start, a_end = edges[a]
        b_start, b_end = edges[b]
        if a_end is None:
            return -against_node(b, a_start)
        if b_end is None:
            return against_node(a, b_start)
        if a_start != b_start:
            return against_node(a, b_start) if a_start < b_start else -against_node(b, a_start)
        return -against_node(b, a_end) if a_end < b_end else against_node(a, b_end)

    # Each route occupies only its visible intervals. Long connections terminate
    # in matching arrows near each endpoint instead of widening every middle row.
    crossing = [[] for _ in commits]
    for edge, (start, end) in enumerate(edges):
        if end is None:
            if start + 1 < count:
                crossing[start + 1].append(edge)
        elif end - start >= LONG_EDGE:
            crossing[start + 1].append(edge)
            crossing[end - 1].append(edge)
        else:
            for row in range(start + 1, end):
                crossing[row].append(edge)
    lanes = []
    for row in range(count):
        # Continuations into unloaded history follow ordinary crossing routes
        # when their priority ties (the boundary arrow occupies the outer lane).
        routes = sorted(crossing[row], key=lambda e: (edges[e][1] is None, edges[e][0], edges[e][1] or count))
        ordered = sorted([node(row), *routes], key=cmp_to_key(compare))
        lanes.append({element: lane for lane, element in enumerate(ordered)})

    rows, width = [], 1
    for row in range(count):
        elements = []

        def emit(edge, position, direction):
            nonlocal width
            start, end = edges[edge]
            up = direction == 'UP'
            neighbour = row - 1 if up else row + 1
            endpoint = start if up else end
            other = None
            if 0 <= neighbour < count:
                other = lanes[neighbour].get(edge)
                if other is None and endpoint is not None:
                    other = lanes[neighbour].get(node(endpoint))
            arrow = (end is None and not up and row == start + 1) or (
                end is not None and end - start >= LONG_EDGE and row == (end - 1 if up else start + 1))
            if other is None:
                if not arrow:
                    return
                other = position
            width = max(width, position + 1, other + 1)
            elements.append({'kind': 'edge', 'position': position, 'other': other,
                             'direction': direction, 'color': edge_colour(edge), 'style': 'SOLID', 'arrow': arrow})

        for element, lane in lanes[row].items():
            width = max(width, lane + 1)
            if element < 0:
                # Adjacent straight child is painted first, then other children,
                # then parents in Git's ordered-parent sequence.
                above = sorted(incoming[row], key=lambda e: (not (edges[e][0] == row-1 and len(outgoing[row-1]) == 1), edges[e][0]))
                for edge in above:
                    emit(edge, lane, 'UP')
                for edge in outgoing[row]:
                    emit(edge, lane, 'DOWN')
            else:
                emit(element, lane, 'DOWN')
                emit(element, lane, 'UP')
        elements.append({'kind': 'node', 'position': lanes[row][node(row)], 'color': ranks[row]})
        rows.append({'id': commits[row]['id'], 'elements': elements})
    return {'rows': rows, 'width': width, 'engine': ENGINE}


if __name__ == '__main__':
    import json
    import sys
    try:
        request = json.loads(sys.argv[1]) if len(sys.argv) > 1 else json.load(sys.stdin)
        print(json.dumps({'ok': True, 'result': layout(request)}, separators=(',', ':')))
    except Exception as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
