import * as assert from 'assert';
import * as vscode from 'vscode';
import { PartInventoryDatabase } from '../database';
import { normalizeDatasheetPath } from '../extension';

suite('Extension Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	test('extension activates and registers its views', async () => {
		const extension = vscode.extensions.all.find(candidate => candidate.packageJSON.name === 'part-inventory');
		assert.ok(extension, 'Part Inventory extension should be loaded in the test host.');

		await extension.activate();
		const commands = await vscode.commands.getCommands(true);
		assert.ok(commands.includes('part-inventory.addPart'));
		assert.ok(commands.includes('part-inventory.openPart'));
		assert.ok(commands.includes('part-inventory.openCategory'));
		assert.ok(commands.includes('part-inventory.searchParts'));
		assert.ok(commands.includes('part-inventory.openDatasheet'));
		assert.ok(commands.includes('part-inventory.backupDatabase'));
		assert.ok(commands.includes('part-inventory.restoreDatabase'));
	});

	test('datasheet paths are normalized when entered with surrounding quotes', () => {
		assert.strictEqual(
			normalizeDatasheetPath('"C:\\Users\\vklad\\OneDrive\\Документы\\Datasheets\\cd74hc390.pdf"'),
			'C:\\Users\\vklad\\OneDrive\\Документы\\Datasheets\\cd74hc390.pdf',
		);
		assert.strictEqual(normalizeDatasheetPath(' datasheets/part.pdf '), 'datasheets/part.pdf');
	});

	test('categories can be nested and categories with children cannot be deleted', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const parentId = database.addCategory('Passive');
			const childId = database.addCategory('Resistors', parentId);

			assert.deepStrictEqual(database.getCategories(parentId).map(category => category.id), [childId]);
			assert.throws(() => database.deleteCategory(parentId), /child categories/);

			database.deleteCategory(childId);
			database.deleteCategory(parentId);
			assert.deepStrictEqual(database.getAllCategories(), []);
		} finally {
			database.close();
		}
	});

	test('categories can move under another category without creating a cycle', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const sourceId = database.addCategory('Electronics');
			const destinationId = database.addCategory('Components');
			const childId = database.addCategory('Logic ICs', sourceId);

			assert.throws(() => database.moveCategory(sourceId, childId), /descendants/);
			assert.throws(() => database.moveCategory(sourceId, sourceId), /itself/);

			database.moveCategory(childId, destinationId);
			assert.strictEqual(database.getCategory(childId)?.parentId, destinationId);
			database.moveCategory(sourceId, destinationId);
			assert.strictEqual(database.getCategory(sourceId)?.parentId, destinationId);
		} finally {
			database.close();
		}
	});

	test('parts can be added, have quantity changed, and prevent deleting their category', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const categoryId = database.addCategory('Logic');
			const partId = database.addPart({
				partNumber: '74HC390',
				categoryId,
				packageName: 'DIP-16',
				quantity: 4,
				location: 'A1',
				datasheetPath: '',
				notes: '',
			});

			database.setPartQuantity(partId, 9);
			assert.strictEqual(database.getPart(partId)?.quantity, 9);
			assert.throws(() => database.deleteCategory(categoryId), /parts in this category/);
			assert.throws(() => database.setPartQuantity(partId, -1), /non-negative whole number/);

			database.updatePart(partId, {
				partNumber: '74HC390N',
				categoryId,
				packageName: 'PDIP-16',
				quantity: 12,
				location: 'B2',
				datasheetPath: 'datasheets/74hc390.pdf',
				notes: 'Updated part',
			});
			assert.deepStrictEqual(database.getPart(partId), {
				id: partId,
				partNumber: '74HC390N',
				categoryId,
				packageName: 'PDIP-16',
				quantity: 12,
				location: 'B2',
				datasheetPath: 'datasheets/74hc390.pdf',
				notes: 'Updated part',
			});
			assert.throws(() => database.updatePart(999, {
				partNumber: 'missing',
				categoryId,
				packageName: '',
				quantity: 0,
				location: '',
				datasheetPath: '',
				notes: '',
			}), /no longer exists/);

			database.deletePart(partId);
			database.deleteCategory(categoryId);
			assert.deepStrictEqual(database.getParts(), []);
		} finally {
			database.close();
		}
	});

	test('inventory summary counts categories, components, units, and distinct locations', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const parentId = database.addCategory('Passives');
			const categoryId = database.addCategory('Resistors', parentId);
			database.addPart({
				partNumber: '10K',
				categoryId,
				packageName: '0603',
				quantity: 12,
				location: 'A1',
				datasheetPath: '',
				notes: '',
			});
			database.addPart({
				partNumber: '1K',
				categoryId,
				packageName: '0603',
				quantity: 3,
				location: 'A1',
				datasheetPath: '',
				notes: '',
			});
			database.addPart({
				partNumber: '100K',
				categoryId,
				packageName: '0603',
				quantity: 0,
				location: 'B2',
				datasheetPath: '',
				notes: '',
			});

			assert.deepStrictEqual(database.getInventorySummary(), {
				categoryCount: 2,
				partCount: 3,
				totalUnits: 15,
				locationCount: 2,
			});

			database.deletePart(database.getParts()[0].id);
			assert.strictEqual(database.getInventorySummary().partCount, 2);
		} finally {
			database.close();
		}
	});

	test('database backups preserve inventory and invalid restores leave it unchanged', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const parentId = database.addCategory('Electronics');
			const categoryId = database.addCategory('Logic', parentId);
			const partId = database.addPart({
				partNumber: '74HC00',
				categoryId,
				packageName: 'DIP-14',
				quantity: 5,
				location: 'A1',
				datasheetPath: 'datasheets/74hc00.pdf',
				notes: 'NAND gate',
			});
			const backup = JSON.parse(JSON.stringify(database.createBackup())) as unknown;

			database.deletePart(partId);
			database.restoreBackup(backup);
			assert.deepStrictEqual(database.createBackup(), backup);

			assert.throws(() => database.restoreBackup({
				format: 'part-inventory-backup',
				version: 1,
				categories: [],
				parts: [{ id: partId, partNumber: '', categoryId, packageName: '', quantity: 0,
					location: '', datasheetPath: '', notes: '' }],
			}), /invalid part/);
			assert.deepStrictEqual(database.createBackup(), backup);
		} finally {
			database.close();
		}
	});

	test('parts can be moved to another category', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const originalCategoryId = database.addCategory('Passives');
			const destinationCategoryId = database.addCategory('Resistors');
			const partId = database.addPart({
				partNumber: '10K',
				categoryId: originalCategoryId,
				packageName: '0603',
				quantity: 10,
				location: 'A1',
				datasheetPath: '',
				notes: '',
			});

			database.movePartToCategory(partId, destinationCategoryId);
			assert.strictEqual(database.getParts(originalCategoryId).length, 0);
			assert.strictEqual(database.getParts(destinationCategoryId)[0]?.id, partId);
			assert.throws(() => database.movePartToCategory(999, destinationCategoryId), /no longer exists/);
		} finally {
			database.close();
		}
	});

	test('parts can be searched across inventory fields', () => {
		const database = new PartInventoryDatabase(':memory:');
		try {
			const categoryId = database.addCategory('Resistors');
			database.addPart({
				partNumber: 'RC0603FR-0710KL',
				categoryId,
				packageName: '0603',
				quantity: 25,
				location: 'Drawer A2',
				datasheetPath: 'datasheets/resistors.pdf',
				notes: 'Precision thin film',
			});
			database.addPart({
				partNumber: 'ATMEGA328P',
				categoryId: database.addCategory('Microcontrollers'),
				packageName: 'TQFP-32',
				quantity: 4,
				location: 'Drawer B1',
				datasheetPath: '',
				notes: 'Arduino compatible',
			});

			assert.strictEqual(database.searchParts('rc0603')[0]?.partNumber, 'RC0603FR-0710KL');
			assert.strictEqual(database.searchParts('drawer a2')[0]?.packageName, '0603');
			assert.strictEqual(database.searchParts('precision')[0]?.quantity, 25);
			assert.strictEqual(database.searchParts('microcontrollers')[0]?.partNumber, 'ATMEGA328P');
			assert.strictEqual(database.searchParts('25')[0]?.partNumber, 'RC0603FR-0710KL');
			assert.deepStrictEqual(database.searchParts('not found'), []);
		} finally {
			database.close();
		}
	});
});
