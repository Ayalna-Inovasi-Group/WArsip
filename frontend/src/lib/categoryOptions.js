/**
 * Opsi filter kategori untuk dropdown "Semua kategori".
 *
 * Nama kategori bisa sama di banyak perusahaan (mis. "Keuangan, Invoice & Pajak"
 * ada di 3 perusahaan). Dropdown filter cukup menampilkan **satu** opsi per nama
 * (deduplikasi case-insensitive + trim) dan diurutkan A–Z, sedangkan filternya
 * memakai nama tersebut sehingga mencakup semua perusahaan yang diizinkan RBAC.
 */
export function uniqueCategoryOptions(categories = [], companyId = '') {
  const map = new Map();
  for (const category of categories || []) {
    if (companyId && String(category.companyId) !== String(companyId)) continue;
    const name = String(category?.name ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const existing = map.get(key);
    const fileCount = Number(category.fileCount) || 0;
    if (existing) {
      existing.fileCount += fileCount;
      existing.categoryIds.push(category.id);
    } else {
      map.set(key, { key, name, fileCount, categoryIds: [category.id] });
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'id'));
}
