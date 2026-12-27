/**
 * Utilitas pohon folder untuk halaman Struktur → Kategori & folder.
 *
 * Endpoint `/folders` mengirim daftar datar (setiap folder punya `parentId`).
 * Kategori bisa punya ratusan subfolder bersarang, jadi pohon disusun di klien
 * dan dirender bertahap: default tertutup, dibuka lewat chevron, dan bisa
 * difilter dengan pencarian cepat.
 */

/** Susun daftar folder datar menjadi pohon (urutan anak mengikuti urutan masukan). */
export function buildFolderTree(folders = []) {
  const nodes = new Map();
  for (const folder of folders) nodes.set(folder.id, { ...folder, children: [] });
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parentId != null ? nodes.get(node.parentId) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/** Kumpulkan seluruh id leluhur (parent → root) dari folder yang masuk himpunan `ids`. */
export function collectAncestorIds(folders = [], ids = new Set()) {
  const parentById = new Map(folders.map((folder) => [folder.id, folder.parentId ?? null]));
  const ancestors = new Set();
  for (const folder of folders) {
    if (!ids.has(folder.id)) continue;
    let parentId = parentById.get(folder.id) ?? null;
    while (parentId !== null && !ancestors.has(parentId)) {
      ancestors.add(parentId);
      parentId = parentById.get(parentId) ?? null;
    }
  }
  return ancestors;
}

/** Cocokkan kata kunci dengan nama folder atau path lengkapnya. */
export function folderMatchesQuery(folder, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  return (
    String(folder.name || '').toLowerCase().includes(needle) ||
    String(folder.path || '').toLowerCase().includes(needle)
  );
}

/** Himpunan id yang harus terlihat saat pencarian aktif (hasil cocok + seluruh leluhurnya). */
export function buildVisibleFolderIds(folders = [], query = '') {
  const needle = String(query || '').trim();
  if (!needle) return null;
  const ids = new Set(folders.filter((folder) => folderMatchesQuery(folder, needle)).map((folder) => folder.id));
  for (const id of collectAncestorIds(folders, ids)) ids.add(id);
  return ids;
}

/**
 * Ratakan pohon folder menjadi baris siap render sesuai status buka/tutup.
 * @param {Array} roots hasil `buildFolderTree`
 * @param {{ expanded?: Set<number>, visibleIds?: Set<number> | null }} options
 *   `expanded` = id folder yang sedang terbuka; `visibleIds` (saat mencari) memaksa
 *   cabang yang punya anak cocok untuk terbuka otomatis.
 * @returns {Array<{ folder: object, depth: number, hasChildren: boolean, isOpen: boolean }>}
 */
export function flattenFolderRows(roots = [], { expanded = new Set(), visibleIds = null } = {}) {
  const rows = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      if (visibleIds && !visibleIds.has(node.id)) continue;
      const children = node.children || [];
      const hasChildren = children.length > 0;
      const isOpen = visibleIds
        ? children.some((child) => visibleIds.has(child.id))
        : expanded.has(node.id);
      rows.push({ folder: node, depth, hasChildren, isOpen });
      if (hasChildren && isOpen) walk(children, depth + 1);
    }
  };
  walk(roots, 0);
  return rows;
}
