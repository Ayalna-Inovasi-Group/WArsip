import { query } from '../db/pool.js';
import { env } from '../config/env.js';
import { serializeDate } from '../utils/validate.js';
import { loadDirectoryIndex } from './folderService.js';

function serializeTreeFile(row) {
  const hasThumbnail = Boolean(row.thumbnail_file);
  return {
    key: `file:${row.id}`,
    type: 'file',
    id: row.id,
    name: row.display_name,
    extension: row.extension,
    kind: row.kind,
    sizeBytes: Number(row.size_bytes || 0),
    hasThumbnail,
    thumbnailUrl: hasThumbnail ? `${env.apiBasePath}/files/${row.id}/thumbnail` : null,
    companyId: row.company_id,
    categoryId: row.category_id,
    folderId: row.folder_id ?? null,
    path: `/${row.display_name}`,
    folderPath: null,
    createdAt: serializeDate(row.created_at),
  };
}

/**
 * Bangun pohon arsip lengkap: Perusahaan → Kategori → Folder → Subfolder → File.
 * Setiap node punya fileCount & totalSize (termasuk turunan) untuk ditampilkan di tree view.
 *
 * `allowedCompanyIds` (opsional): `null`/undefined = tanpa batas (admin),
 * array = hanya perusahaan tersebut yang dibangun (RBAC user & bot WhatsApp).
 */
export async function getArchiveTree({ includeFiles = true, companyId = null, allowedCompanyIds = null } = {}) {
  const index = await loadDirectoryIndex();

  // Ringkasan jumlah & ukuran file per node dihitung di MySQL (GROUP BY) →
  // hanya ±1 baris per folder, jauh lebih ringan daripada menarik seluruh baris
  // `files` (8.700+ baris di produksi) hanya untuk menghitung total.
  const statsRows = await query(
    `SELECT company_id, category_id, folder_id, COUNT(*) AS file_count, COALESCE(SUM(size_bytes), 0) AS total_size
       FROM files GROUP BY company_id, category_id, folder_id`,
  );

  const statsByFolder = new Map();
  const statsByCategoryRoot = new Map();
  for (const row of statsRows) {
    const stat = { count: Number(row.file_count || 0), size: Number(row.total_size || 0) };
    if (row.folder_id) statsByFolder.set(Number(row.folder_id), stat);
    else statsByCategoryRoot.set(Number(row.category_id), stat);
  }
  const emptyStat = { count: 0, size: 0 };

  const allowedSet =
    Array.isArray(allowedCompanyIds) ? new Set(allowedCompanyIds.map((id) => Number(id))) : null;
  const isCompanyVisible = (id) => {
    if (companyId && Number(companyId) !== Number(id)) return false;
    if (!allowedSet) return true;
    return allowedSet.has(Number(id));
  };

  // Daftar file lengkap HANYA diambil bila benar-benar diminta
  // (`includeFiles=false` dipakai frontend: file dimuat per folder saat di-expand).
  const filesByFolder = new Map();
  const filesByCategoryRoot = new Map();
  if (includeFiles) {
    const fileRows = await query(
      `SELECT id, company_id, category_id, folder_id, display_name, extension, kind, size_bytes, thumbnail_file, created_at
       FROM files ORDER BY display_name ASC`,
    );
    for (const row of fileRows) {
      const item = serializeTreeFile(row);
      if (row.folder_id) {
        if (!filesByFolder.has(row.folder_id)) filesByFolder.set(row.folder_id, []);
        filesByFolder.get(row.folder_id).push(item);
      } else {
        if (!filesByCategoryRoot.has(row.category_id)) filesByCategoryRoot.set(row.category_id, []);
        filesByCategoryRoot.get(row.category_id).push(item);
      }
    }
  }

  const buildFolderNode = (folder) => {
    const entry = index.getFolder(folder.id);
    const children = index.childFolders(folder.id).map(buildFolderNode);
    const files = filesByFolder.get(folder.id) || [];
    const stat = statsByFolder.get(Number(folder.id)) || emptyStat;
    const decoratedFiles = includeFiles
      ? files.map((file) => ({
          ...file,
          companyId: entry.companyId,
          folderPath: entry.path,
          path: `${entry.path}/${file.name}`,
        }))
      : null;
    const fileCount = stat.count + children.reduce((sum, child) => sum + child.fileCount, 0);
    const totalSize = stat.size + children.reduce((sum, child) => sum + child.totalSize, 0);
    const node = {
      key: `folder:${folder.id}`,
      type: 'folder',
      id: folder.id,
      companyId: entry.companyId,
      companyName: entry.companyName,
      companySlug: entry.companySlug,
      categoryId: folder.categoryId,
      categoryName: entry.categoryName,
      parentId: folder.parentId ?? null,
      sortOrder: Number(folder.sortOrder ?? 0),
      name: folder.name,
      path: entry.path,
      depth: entry.depth,
      childFolderCount: children.length,
      directFileCount: stat.count,
      fileCount,
      totalSize,
      createdAt: serializeDate(entry.createdAt),
      children,
    };
    if (includeFiles) node.files = decoratedFiles || [];
    return node;
  };

  const buildCategoryNode = (category, company) => {
    const children = index.rootChildren(category.id).map(buildFolderNode);
    const rootPath = `/${company.name}/${category.name}`;
    const files = filesByCategoryRoot.get(category.id) || [];
    const stat = statsByCategoryRoot.get(Number(category.id)) || emptyStat;
    const decoratedFiles = includeFiles
      ? files.map((file) => ({
          ...file,
          folderPath: rootPath,
          path: `${rootPath}/${file.name}`,
        }))
      : null;
    const fileCount = stat.count + children.reduce((sum, child) => sum + child.fileCount, 0);
    const totalSize = stat.size + children.reduce((sum, child) => sum + child.totalSize, 0);
    const node = {
      key: `category:${category.id}`,
      type: 'category',
      id: category.id,
      companyId: company.id,
      companyName: company.name,
      companySlug: company.slug,
      parentId: category.parentId ?? null,
      sortOrder: Number(category.sortOrder ?? 0),
      name: category.name,
      slug: category.slug,
      description: category.description ?? null,
      path: rootPath,
      childFolderCount: children.length,
      directFileCount: stat.count,
      fileCount,
      totalSize,
      createdAt: serializeDate(category.createdAt),
      children,
    };
    if (includeFiles) node.files = decoratedFiles || [];
    return node;
  };

  const companyNodes = index.companies
    .filter((company) => isCompanyVisible(company.id))
    .map((company) => {
      const categories = index
        .categoriesByCompany(company.id)
        .map((category) => buildCategoryNode(category, company));
      const fileCount = categories.reduce((sum, category) => sum + category.fileCount, 0);
      const totalSize = categories.reduce((sum, category) => sum + category.totalSize, 0);
      return {
        key: `company:${company.id}`,
        type: 'company',
        id: company.id,
        name: company.name,
        slug: company.slug,
        shortName: company.shortName ?? null,
        description: company.description ?? null,
        isActive: Boolean(company.isActive),
        sortOrder: Number(company.sortOrder ?? 0),
        path: `/${company.name}`,
        categoryCount: categories.length,
        fileCount,
        totalSize,
        createdAt: serializeDate(company.createdAt),
        children: categories,
      };
    });

  const scopeCategories = index.categories.filter((category) => isCompanyVisible(category.companyId));
  const scopeFolders = index.folders.filter((folder) => {
    const category = index.categoryById.get(folder.categoryId);
    return category ? isCompanyVisible(category.companyId) : false;
  });

  return {
    companies: companyNodes,
    totals: {
      companies: companyNodes.length,
      categories: scopeCategories.length,
      folders: scopeFolders.length,
      files: companyNodes.reduce((sum, company) => sum + company.fileCount, 0),
      sizeBytes: companyNodes.reduce((sum, company) => sum + company.totalSize, 0),
    },
  };
}
