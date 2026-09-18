/**
 * A doubly-linked list whose nodes are the caller's own objects.
 *
 * Links live on the items themselves as `_prev` and `_next`, so there are no wrapper
 * nodes to allocate and an item can be removed in constant time given only the item —
 * no search. That is the whole reason this exists rather than an array: the render order
 * holds thousands of primitives and groups that are spliced in and out constantly.
 *
 * The cost is that an item can only be in one list at a time.
 *
 * Refactored from the minified bundle: `Lh` -> createLinkedList. Internals:
 *   n -> append   o -> clear   i -> remove   a -> getNext   l -> getPrevious
 *   c -> insertAfter   u -> insertBefore   d -> forEach   f -> toArray
 */

export function createLinkedList() {
  let head = null;
  let tail = null;

  /**
   * Inserts `item` after `node`, or at the head when `node` is null.
   *
   * @throws {Error} if `item` is not an object — it has to carry the link fields
   */
  function insertAfter(node, item) {
    if (!item || typeof item !== 'object') throw new Error('Object Required');

    item._prev = node || null;

    if (node) {
      item._next = node._next;
      node._next = item;
    } else {
      item._next = head;
      head = item;
    }

    if (item._next) item._next._prev = item;
    else tail = item;
  }

  function append(item) {
    insertAfter(tail, item);
  }

  /** Inserts before `node`, or appends when `node` is null. */
  function insertBefore(node, item) {
    if (node) insertAfter(node._prev || null, item);
    else append(item);
  }

  /**
   * Unlinks an item.
   *
   * The item's own `_prev`/`_next` are deliberately left set: `forEach` may be mid-walk
   * and holding this node, and clearing them would end the walk early.
   */
  function remove(item) {
    if (item._prev) item._prev._next = item._next;
    else head = item._next;

    if (item._next) item._next._prev = item._prev;
    else tail = item._prev;
  }

  function clear() {
    head = null;
    tail = null;
  }

  /**
   * Walks the list head to tail.
   *
   * A visitor may **return a node to jump to**, and iteration continues from *after* it.
   * That is how a caller skips a whole range in one step — the group tree returns a
   * group's end marker to skip its entire subtree without visiting the contents.
   *
   * @param {(item: object) => object|undefined} visit
   */
  function forEach(visit) {
    for (let node = head; node; node = node._next) {
      const jumpTo = visit(node);
      if (jumpTo) node = jumpTo;
    }
  }

  function toArray() {
    const items = [];
    for (let node = head; node; node = node._next) items.push(node);
    return items;
  }

  return {
    append,
    clear,
    forEach,
    // RECONSTRUCTED (GAPS.md §3). The artifact returned `getFirst: r, getLast: s` with no
    // local `r` or `s` declared anywhere in the factory — it declares nine locals, none
    // with those names — so both resolved to module-level bindings from the public API
    // adapter: `getFirst` returned the callbackify wrapper and `getLast` the chart
    // adapter. For a doubly-linked list holding `head` and `tail` there is only one
    // sensible reading, and they must be getters because both are reassigned.
    getFirst: () => head,
    getLast: () => tail,
    getNext: item => item._next,
    getPrevious: item => item._prev,
    insertAfter,
    insertBefore,
    remove,
    toArray,
  };
}
