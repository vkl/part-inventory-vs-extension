import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';

export interface Category {
	id: number;
	name: string;
	parentId: number | undefined;
}

export interface Part {
	id: number;
	partNumber: string;
	categoryId: number;
	packageName: string;
	quantity: number;
	location: string;
	datasheetPath: string;
	notes: string;
}

export interface NewPart {
	partNumber: string;
	categoryId: number;
	packageName: string;
	quantity: number;
	location: string;
	datasheetPath: string;
	notes: string;
}

export interface InventorySummary {
	categoryCount: number;
	partCount: number;
	totalUnits: number;
	locationCount: number;
}

export interface InventoryBackup {
	format: 'part-inventory-backup';
	version: 1;
	categories: Array<Omit<Category, 'parentId'> & { parentId: number | null }>;
	parts: Part[];
}

export class PartInventoryDatabase {
	private readonly database: DatabaseSync;

	constructor(path: string) {
		this.database = new DatabaseSync(path);
		this.database.exec(`
			PRAGMA foreign_keys = ON;
			CREATE TABLE IF NOT EXISTS Category (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				name TEXT NOT NULL CHECK (length(trim(name)) > 0),
				parent_id INTEGER REFERENCES Category(id) ON DELETE RESTRICT
			);
			CREATE TABLE IF NOT EXISTS Part (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				part_number TEXT NOT NULL CHECK (length(trim(part_number)) > 0),
				category_id INTEGER NOT NULL REFERENCES Category(id) ON DELETE RESTRICT,
				"package" TEXT NOT NULL DEFAULT '',
				quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
				location TEXT NOT NULL DEFAULT '',
				datasheet_path TEXT NOT NULL DEFAULT '',
				notes TEXT NOT NULL DEFAULT ''
			);
		`);
	}

	getCategories(parentId?: number): Category[] {
		const rows = this.database.prepare(`
			SELECT id, name, parent_id FROM Category
			WHERE parent_id IS ?
			ORDER BY name COLLATE NOCASE
		`).all(parentId ?? null);
		return rows.map(row => this.mapCategory(row));
	}

	getAllCategories(): Category[] {
		return this.database.prepare(`
			SELECT id, name, parent_id FROM Category
			ORDER BY name COLLATE NOCASE
		`).all().map(row => this.mapCategory(row));
	}

	getInventorySummary(): InventorySummary {
		const row = this.database.prepare(`
			SELECT
				(SELECT COUNT(*) FROM Category) AS category_count,
				(SELECT COUNT(*) FROM Part) AS part_count,
				(SELECT COALESCE(SUM(quantity), 0) FROM Part) AS total_units,
				(SELECT COUNT(DISTINCT NULLIF(trim(location), '')) FROM Part) AS location_count
		`).get();
		if (!row) {
			throw new Error('Unable to read inventory summary.');
		}
		return {
			categoryCount: Number(row.category_count),
			partCount: Number(row.part_count),
			totalUnits: Number(row.total_units),
			locationCount: Number(row.location_count),
		};
	}

	getCategory(id: number): Category | undefined {
		const row = this.database.prepare(
			'SELECT id, name, parent_id FROM Category WHERE id = ?',
		).get(id);
		return row ? this.mapCategory(row) : undefined;
	}

	hasCategoryChildren(id: number): boolean {
		const row = this.database.prepare(
			'SELECT 1 AS found FROM Category WHERE parent_id = ? LIMIT 1',
		).get(id);
		return row !== undefined;
	}

	addCategory(name: string, parentId?: number): number {
		const normalizedName = name.trim();
		if (!normalizedName) {
			throw new Error('Category name is required.');
		}
		const result = this.database.prepare(
			'INSERT INTO Category (name, parent_id) VALUES (?, ?)',
		).run(normalizedName, parentId ?? null);
		return Number(result.lastInsertRowid);
	}

	moveCategory(id: number, parentId: number): void {
		if (!this.getCategory(id)) {
			throw new Error('The selected category no longer exists.');
		}
		if (!this.getCategory(parentId)) {
			throw new Error('The destination category no longer exists.');
		}
		if (id === parentId) {
			throw new Error('A category cannot be moved into itself.');
		}
		const descendant = this.database.prepare(`
			WITH RECURSIVE descendants(id) AS (
				SELECT id FROM Category WHERE parent_id = ?
				UNION
				SELECT category.id
				FROM Category category
				JOIN descendants ON category.parent_id = descendants.id
			)
			SELECT 1 AS found FROM descendants WHERE id = ? LIMIT 1
		`).get(id, parentId);
		if (descendant) {
			throw new Error('A category cannot be moved into itself or one of its descendants.');
		}
		this.database.prepare('UPDATE Category SET parent_id = ? WHERE id = ?').run(parentId, id);
	}

	deleteCategory(id: number): void {
		if (!this.getCategory(id)) {
			throw new Error('The selected category no longer exists.');
		}
		if (this.hasCategoryChildren(id)) {
			throw new Error("Delete or move this category's child categories first.");
		}
		const part = this.database.prepare(
			'SELECT 1 AS found FROM Part WHERE category_id = ? LIMIT 1',
		).get(id);
		if (part) {
			throw new Error('Delete or move the parts in this category first.');
		}
		this.database.prepare('DELETE FROM Category WHERE id = ?').run(id);
	}

	addPart(part: NewPart): number {
		const normalizedPart = this.validatePart(part);
		const result = this.database.prepare(`
			INSERT INTO Part (
				part_number, category_id, "package", quantity, location, datasheet_path, notes
			) VALUES (?, ?, ?, ?, ?, ?, ?)
		`).run(
			normalizedPart.partNumber,
			normalizedPart.categoryId,
			normalizedPart.packageName,
			normalizedPart.quantity,
			normalizedPart.location,
			normalizedPart.datasheetPath,
			normalizedPart.notes,
		);
		return Number(result.lastInsertRowid);
	}

	updatePart(id: number, part: NewPart): void {
		const normalizedPart = this.validatePart(part);
		const result = this.database.prepare(`
			UPDATE Part
			SET part_number = ?, category_id = ?, "package" = ?, quantity = ?,
				location = ?, datasheet_path = ?, notes = ?
			WHERE id = ?
		`).run(
			normalizedPart.partNumber,
			normalizedPart.categoryId,
			normalizedPart.packageName,
			normalizedPart.quantity,
			normalizedPart.location,
			normalizedPart.datasheetPath,
			normalizedPart.notes,
			id,
		);
		if (result.changes === 0) {
			throw new Error('The selected part no longer exists.');
		}
	}

	movePartToCategory(id: number, categoryId: number): void {
		if (!this.getCategory(categoryId)) {
			throw new Error('The destination category no longer exists.');
		}
		const result = this.database.prepare(
			'UPDATE Part SET category_id = ? WHERE id = ?',
		).run(categoryId, id);
		if (result.changes === 0) {
			throw new Error('The selected part no longer exists.');
		}
	}

	getParts(categoryId?: number): Part[] {
		const rows = categoryId === undefined
			? this.database.prepare(`
				SELECT id, part_number, category_id, "package", quantity, location, datasheet_path, notes
				FROM Part ORDER BY part_number COLLATE NOCASE
			`).all()
			: this.database.prepare(`
				SELECT id, part_number, category_id, "package", quantity, location, datasheet_path, notes
				FROM Part WHERE category_id = ? ORDER BY part_number COLLATE NOCASE
			`).all(categoryId);
		return rows.map(row => this.mapPart(row));
	}

	searchParts(query: string): Part[] {
		const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		if (terms.length === 0) {
			return this.getParts();
		}

		const rows = this.database.prepare(`
			SELECT part.id, part.part_number, part.category_id, part."package",
				part.quantity, part.location, part.datasheet_path, part.notes
			FROM Part AS part
			LEFT JOIN Category AS category ON category.id = part.category_id
			ORDER BY part.part_number COLLATE NOCASE
		`).all();

		return rows
			.map(row => this.mapPart(row))
			.filter(part => {
				const categoryName = this.getCategory(part.categoryId)?.name ?? '';
				const searchable = [
					part.partNumber,
					categoryName,
					part.packageName,
					part.location,
					part.datasheetPath,
					part.notes,
					String(part.quantity),
				].join(' ').toLowerCase();
				return terms.every(term => searchable.includes(term));
			});
	}

	getPart(id: number): Part | undefined {
		const row = this.database.prepare(`
			SELECT id, part_number, category_id, "package", quantity, location, datasheet_path, notes
			FROM Part WHERE id = ?
		`).get(id);
		return row ? this.mapPart(row) : undefined;
	}

	deletePart(id: number): void {
		const result = this.database.prepare('DELETE FROM Part WHERE id = ?').run(id);
		if (result.changes === 0) {
			throw new Error('The selected part no longer exists.');
		}
	}

	setPartQuantity(id: number, quantity: number): void {
		this.validateQuantity(quantity);
		const result = this.database.prepare(
			'UPDATE Part SET quantity = ? WHERE id = ?',
		).run(quantity, id);
		if (result.changes === 0) {
			throw new Error('The selected part no longer exists.');
		}
	}

	createBackup(): InventoryBackup {
		return {
			format: 'part-inventory-backup',
			version: 1,
			categories: this.getAllCategories().map(category => ({
				...category,
				parentId: category.parentId ?? null,
			})),
			parts: this.getParts(),
		};
	}

	restoreBackup(value: unknown): void {
		const backup = this.validateBackup(value);
		const categoriesById = new Map(backup.categories.map(category => [category.id, category]));
		const orderedCategories: typeof backup.categories = [];
		const visited = new Set<number>();
		const visiting = new Set<number>();
		const visit = (id: number): void => {
			if (visited.has(id)) {
				return;
			}
			if (visiting.has(id)) {
				throw new Error('Backup contains a category cycle.');
			}
			visiting.add(id);
			const category = categoriesById.get(id);
			if (!category) {
				throw new Error('Backup contains an invalid category.');
			}
			if (category.parentId !== null) {
				visit(category.parentId);
			}
			visiting.delete(id);
			visited.add(id);
			orderedCategories.push(category);
		};
		for (const category of backup.categories) {
			visit(category.id);
		}

		const existingCategories = this.getAllCategories();
		const childrenByParent = new Map<number | undefined, Category[]>();
		for (const category of existingCategories) {
			const children = childrenByParent.get(category.parentId) ?? [];
			children.push(category);
			childrenByParent.set(category.parentId, children);
		}
		const categoriesToDelete: Category[] = [];
		const visitExisting = (category: Category): void => {
			for (const child of childrenByParent.get(category.id) ?? []) {
				visitExisting(child);
			}
			categoriesToDelete.push(category);
		};
		for (const category of childrenByParent.get(undefined) ?? []) {
			visitExisting(category);
		}

		this.database.exec('BEGIN IMMEDIATE');
		try {
			this.database.exec('DELETE FROM Part;');
			const deleteCategory = this.database.prepare('DELETE FROM Category WHERE id = ?');
			for (const category of categoriesToDelete) {
				deleteCategory.run(category.id);
			}
			const insertCategory = this.database.prepare(
				'INSERT INTO Category (id, name, parent_id) VALUES (?, ?, ?)',
			);
			for (const category of orderedCategories) {
				insertCategory.run(category.id, category.name, category.parentId);
			}
			const insertPart = this.database.prepare(`
				INSERT INTO Part (
					id, part_number, category_id, "package", quantity, location, datasheet_path, notes
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			`);
			for (const part of backup.parts) {
				insertPart.run(
					part.id,
					part.partNumber,
					part.categoryId,
					part.packageName,
					part.quantity,
					part.location,
					part.datasheetPath,
					part.notes,
				);
			}
			this.database.exec('COMMIT');
		} catch (error) {
			this.database.exec('ROLLBACK');
			throw error;
		}
	}

	close(): void {
		this.database.close();
	}

	private validateBackup(value: unknown): InventoryBackup {
		if (!this.isRecord(value)
			|| value.format !== 'part-inventory-backup'
			|| value.version !== 1
			|| !Array.isArray(value.categories)
			|| !Array.isArray(value.parts)) {
			throw new Error('File is not a supported Part Inventory backup.');
		}

		const categoryIds = new Set<number>();
		const categories: InventoryBackup['categories'] = value.categories.map(category => {
			if (!this.isRecord(category)
				|| !this.isId(category.id)
				|| typeof category.name !== 'string'
				|| !category.name.trim()
				|| (category.parentId !== null && !this.isId(category.parentId))
				|| categoryIds.has(category.id)) {
				throw new Error('Backup contains an invalid category.');
			}
			categoryIds.add(category.id);
			return {
				id: category.id,
				name: category.name.trim(),
				parentId: category.parentId,
			};
		});
		if (categories.some(category => category.parentId !== null && !categoryIds.has(category.parentId))) {
			throw new Error('Backup contains a category with a missing parent.');
		}

		const partIds = new Set<number>();
		const parts: Part[] = value.parts.map(part => {
			if (!this.isRecord(part)
				|| !this.isId(part.id)
				|| typeof part.partNumber !== 'string'
				|| !part.partNumber.trim()
				|| !this.isId(part.categoryId)
				|| !categoryIds.has(part.categoryId)
				|| typeof part.packageName !== 'string'
				|| !Number.isSafeInteger(part.quantity)
				|| (part.quantity as number) < 0
				|| typeof part.location !== 'string'
				|| typeof part.datasheetPath !== 'string'
				|| typeof part.notes !== 'string'
				|| partIds.has(part.id)) {
				throw new Error('Backup contains an invalid part.');
			}
			partIds.add(part.id);
			return {
				id: part.id,
				partNumber: part.partNumber.trim(),
				categoryId: part.categoryId,
				packageName: part.packageName,
				quantity: part.quantity as number,
				location: part.location,
				datasheetPath: part.datasheetPath,
				notes: part.notes,
			};
		});
		return { format: 'part-inventory-backup', version: 1, categories, parts };
	}

	private isRecord(value: unknown): value is Record<string, unknown> {
		return typeof value === 'object' && value !== null && !Array.isArray(value);
	}

	private isId(value: unknown): value is number {
		return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
	}

	private validateQuantity(quantity: number): void {
		if (!Number.isSafeInteger(quantity) || quantity < 0) {
			throw new Error('Quantity must be a non-negative whole number.');
		}
	}

	private validatePart(part: NewPart): NewPart {
		const partNumber = part.partNumber.trim();
		if (!partNumber) {
			throw new Error('Part number is required.');
		}
		this.validateQuantity(part.quantity);
		return { ...part, partNumber };
	}

	private mapCategory(row: Record<string, SQLOutputValue>): Category {
		return {
			id: Number(row.id),
			name: String(row.name),
			parentId: row.parent_id === null ? undefined : Number(row.parent_id),
		};
	}

	private mapPart(row: Record<string, SQLOutputValue>): Part {
		return {
			id: Number(row.id),
			partNumber: String(row.part_number),
			categoryId: Number(row.category_id),
			packageName: String(row.package),
			quantity: Number(row.quantity),
			location: String(row.location),
			datasheetPath: String(row.datasheet_path),
			notes: String(row.notes),
		};
	}
}
