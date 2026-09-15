/**
 * A hierarchy of render groups, represented as ranges inside one flat linked list.
 *
 * A group is not a container. It is a **pair of sentinel nodes** — a start marker and an
 * end marker — sitting in the same flat list as the primitives. Everything between them
 * belongs to the group, and nesting is just nesting of ranges.
 *
 * That representation is what makes the render order cheap. Drawing is a single walk of
 * one list; there is no tree traversal and no per-group array. Inserting into a group means
 * inserting before its end marker, so z-order within a group is positional. And a group can
 * be skipped wholesale by jumping the walk to its end marker, which is exactly what the
 * list's `forEach` jump return is for.
 *
 * Refactored from the minified bundle: `Bh` -> createGroup, `Th` -> createGroupTree.
 */

/**
 * Creates a group's markers and inserts nothing — placement is the tree's job.
 *
 * Both markers are shallow copies of the group's value, so a marker carries the group's own
 * fields (layer flags and so on) and can be treated as an ordinary list node by the draw
 * loop. `isStart` distinguishes them, and each holds a reference to its partner so either
 * end can find the other.
 *
 * @param {object} value the group's data; must have an `id`
 * @param {object|undefined} parent the enclosing group
 * @param {object} list the flat list both markers live in
 */
export function createGroup(value, parent, list) {
  const children = new Map();

  const startMarker = Object.assign({}, value, { isStart: true, isGroup: true });
  const endMarker = Object.assign({}, value, { isStart: false, isGroup: true });
  startMarker.endMarker = endMarker;
  endMarker.startMarker = startMarker;

  return {
    /** Adds an item as the group's last child. */
    insert(item) {
      list.insertBefore(endMarker, item);
    },
    getStartMarker: () => startMarker,
    getEndMarker: () => endMarker,
    getValue: () => value,
    getParent: () => parent,
    getChildren: () => children,
  };
}

/**
 * A tree of groups over a flat linked list.
 *
 * @param {object} list the flat list, from `createLinkedList`
 */
export function createGroupTree(list) {
  const roots = new Map();

  /**
   * Adds a group, either at the root or inside `parent`.
   *
   * A nested group's markers are placed in two steps: the start marker goes before the
   * parent's end marker, then the end marker goes immediately after the start. Doing it in
   * that order means the new group is always nested *inside* the parent's range and empty,
   * regardless of what the parent already contains.
   *
   * @returns {object} the new group
   */
  function append(value, parent) {
    const group = createGroup(value, parent, list);

    if (parent) {
      parent.getChildren().set(value.id, group);
      list.insertBefore(parent.getEndMarker(), group.getStartMarker());
      list.insertAfter(group.getStartMarker(), group.getEndMarker());
    } else {
      roots.set(value.id, group);
      list.append(group.getStartMarker());
      list.append(group.getEndMarker());
    }

    return group;
  }

  /**
   * Whether a path of ids resolves to a group.
   *
   * @param {string[]} path ids from the root down
   */
  function hasPath(path) {
    let group;
    return path.every(id => {
      group = group ? group.getChildren().get(id) : roots.get(id);
      return !!group;
    });
  }

  /**
   * Resolves a path of ids to a group.
   *
   * @throws {Error} naming the last id that *did* resolve, so a caller can see how far the
   *   path got rather than only that it failed
   */
  function get(path) {
    let group;
    let lastFound;

    const complete = path.every(id => {
      group = group ? group.getChildren().get(id) : roots.get(id);
      if (group) lastFound = id;
      return !!group;
    });

    if (!complete) throw new Error(`Path not found: ${path}. Last entry: ${lastFound}`);
    return group;
  }

  return { append, hasPath, get };
}
