import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { PartInventoryDatabase, type Category, type NewPart, type Part } from './database';

class CategoryTreeItem extends vscode.TreeItem {
	constructor(
		readonly category: Category,
		collapsibleState: vscode.TreeItemCollapsibleState,
		contextValue = 'category',
	) {
		super(category.name, collapsibleState);
		this.id = `category-${category.id}`;
		this.contextValue = contextValue;
	}
}

class PartTreeItem extends vscode.TreeItem {
	constructor(readonly part: Part) {
		super(part.partNumber, vscode.TreeItemCollapsibleState.None);
		this.iconPath = new vscode.ThemeIcon('chip');
		this.id = `part-${part.id}`;
		this.contextValue = 'part';
		this.command = {
			command: 'part-inventory.openPart',
			title: 'Open Part Details',
			arguments: [this],
		};
		this.description = [
			`Qty: ${part.quantity}`,
			part.packageName,
			part.location,
		].filter(Boolean).join(' | ');
		this.tooltip = [
			`Part number: ${part.partNumber}`,
			`Quantity: ${part.quantity}`,
			part.packageName && `Package: ${part.packageName}`,
			part.location && `Location: ${part.location}`,
			part.datasheetPath && `Datasheet: ${part.datasheetPath}`,
			part.notes && `Notes: ${part.notes}`,
		].filter((value): value is string => Boolean(value)).join('\n');
	}
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, character => ({
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		"'": '&#39;',
	})[character] ?? character);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function normalizeDatasheetPath(value: string): string {
	const path = value.trim();
	if (path.length >= 2
		&& ((path.startsWith('"') && path.endsWith('"'))
			|| (path.startsWith("'") && path.endsWith("'")))) {
		return path.slice(1, -1).trim();
	}
	return path;
}

function renderPartWebview(
	webview: vscode.Webview,
	mode: 'details' | 'form' | 'category',
	part: Part | undefined,
	categories: Array<{ category: Category; label: string }>,
	categoryName: string,
	selectedCategoryId: number | undefined,
	nonce: string,
	categoryParts: Part[],
	error?: string,
): string {
	const formMode = mode === 'form';
	const categoryMode = mode === 'category';
	const categoryId = part?.categoryId ?? selectedCategoryId;
	const categoryOptions = categories.map(({ category, label }) => `
		<option value="${category.id}" ${category.id === categoryId ? 'selected' : ''}>
			${escapeHtml(label)}
		</option>
	`).join('');
	const details = part ? `
		<table>
			<tbody>
				<tr><th>Part number</th><td>${escapeHtml(part.partNumber)}</td></tr>
				<tr><th>Category</th><td>${escapeHtml(categoryName)}</td></tr>
				<tr><th>Package</th><td>${escapeHtml(part.packageName) || '(none)'}</td></tr>
				<tr><th>Quantity</th><td>${part.quantity}</td></tr>
				<tr><th>Location</th><td>${escapeHtml(part.location) || '(none)'}</td></tr>
				<tr><th>Datasheet</th><td>${escapeHtml(part.datasheetPath) || '(none)'}</td></tr>
				<tr><th>Notes</th><td>${escapeHtml(part.notes) || '(none)'}</td></tr>
			</tbody>
		</table>
		<button id="edit-part" type="button">Edit part</button>
	` : '<p>This part no longer exists.</p>';
	const componentList = categoryParts.length > 0 ? `
		<table>
			<thead>
				<tr><th>Part number</th><th>Quantity</th><th>Package</th><th>Location</th><th>Datasheet</th></tr>
			</thead>
			<tbody>
				${categoryParts.map(categoryPart => `
					<tr>
						<td><button class="open-part" type="button" data-part-id="${categoryPart.id}">
							${escapeHtml(categoryPart.partNumber)}
						</button></td>
						<td>${categoryPart.quantity}</td>
						<td>${escapeHtml(categoryPart.packageName) || '(none)'}</td>
						<td>${escapeHtml(categoryPart.location) || '(none)'}</td>
						<td>${normalizeDatasheetPath(categoryPart.datasheetPath)
							? `<button class="open-datasheet" type="button" data-part-id="${categoryPart.id}"
								title="${escapeHtml(normalizeDatasheetPath(categoryPart.datasheetPath))}">Open</button>`
							: '(none)'}</td>
					</tr>
				`).join('')}
			</tbody>
		</table>
	` : '<p>No components in this category.</p>';
	const form = formMode ? `
		<form id="part-form">
			<label>Part number
				<input name="partNumber" required maxlength="200" value="${escapeHtml(part?.partNumber ?? '')}">
			</label>
			<label>Category
				<select name="categoryId" required>${categoryOptions}</select>
			</label>
			<label>Package
				<input name="packageName" value="${escapeHtml(part?.packageName ?? '')}">
			</label>
			<label>Quantity
				<input name="quantity" type="number" min="0" step="1" required value="${part?.quantity ?? 0}">
			</label>
			<label>Location
				<input name="location" value="${escapeHtml(part?.location ?? '')}">
			</label>
			<label>Datasheet path
				<input name="datasheetPath" value="${escapeHtml(part?.datasheetPath ?? '')}">
			</label>
			<label>Notes
				<textarea name="notes" rows="5">${escapeHtml(part?.notes ?? '')}</textarea>
			</label>
			<div class="actions">
				<button type="submit" ${categories.length === 0 ? 'disabled' : ''}>Save part</button>
				<button id="cancel" type="button">Cancel</button>
			</div>
		</form>
		${categories.length === 0 ? '<p class="error">Create a category before adding a part.</p>' : ''}
	` : '';
	const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`;

	return `<!DOCTYPE html>
	<html lang="en">
	<head>
		<meta charset="UTF-8">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<meta http-equiv="Content-Security-Policy" content="${csp}">
		<title>Part Inventory</title>
		<style>
			body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); padding: 0 1rem; }
			h1 { font-size: 1.4rem; }
			table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
			th, td { border-bottom: 1px solid var(--vscode-panel-border); padding: .6rem; text-align: left; vertical-align: top; }
			th { width: 9rem; }
			form { max-width: 38rem; }
			label { display: block; margin: .8rem 0; }
			input, select, textarea { box-sizing: border-box; display: block; margin-top: .3rem; padding: .45rem; width: 100%; }
			button { padding: .4rem .8rem; }
			button.open-datasheet { color: var(--vscode-textLink-foreground); }
			.actions { display: flex; gap: .5rem; }
			.error { color: var(--vscode-errorForeground); }
		</style>
	</head>
	<body>
		<h1>${categoryMode ? escapeHtml(categoryName) : formMode ? (part ? 'Edit part' : 'Add part') : 'Part details'}</h1>
		<p id="error" class="error" role="alert">${escapeHtml(error ?? '')}</p>
		${categoryMode ? componentList : formMode ? form : details}
		<script nonce="${nonce}">
			const vscode = acquireVsCodeApi();
			document.querySelectorAll('.open-part').forEach(button => {
				button.addEventListener('click', () => {
					vscode.postMessage({ type: 'openPart', partId: Number(button.dataset.partId) });
				});
			});
			document.querySelectorAll('.open-datasheet').forEach(button => {
				button.addEventListener('click', () => {
					vscode.postMessage({ type: 'openDatasheet', partId: Number(button.dataset.partId) });
				});
			});
			document.getElementById('edit-part')?.addEventListener('click', () => {
				vscode.postMessage({ type: 'edit' });
			});
			document.getElementById('cancel')?.addEventListener('click', () => {
				vscode.postMessage({ type: 'cancel' });
			});
			document.getElementById('part-form')?.addEventListener('submit', event => {
				event.preventDefault();
				const form = new FormData(event.currentTarget);
				vscode.postMessage({
					type: 'save',
					partNumber: form.get('partNumber'),
					categoryId: Number(form.get('categoryId')),
					packageName: form.get('packageName'),
					quantity: Number(form.get('quantity')),
					location: form.get('location'),
					datasheetPath: form.get('datasheetPath'),
					notes: form.get('notes')
				});
			});
			window.addEventListener('message', event => {
				if (event.data?.type === 'error') {
					document.getElementById('error').textContent = event.data.message;
				}
			});
		</script>
	</body>
	</html>`;
}

class CategoryTreeProvider implements vscode.TreeDataProvider<CategoryTreeItem> {
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changeEmitter.event;

	constructor(private readonly database: PartInventoryDatabase) {}

	refresh(): void {
		this.changeEmitter.fire();
	}

	getTreeItem(element: CategoryTreeItem): vscode.TreeItem {
		return element;
	}

	getChildren(element?: CategoryTreeItem): CategoryTreeItem[] {
		const categories = this.database.getCategories(element?.category.id);
		return categories.map(category => new CategoryTreeItem(
			category,
			this.database.hasCategoryChildren(category.id)
				? vscode.TreeItemCollapsibleState.Collapsed
				: vscode.TreeItemCollapsibleState.None,
		));
	}
}

class PartsTreeProvider implements vscode.TreeDataProvider<CategoryTreeItem | PartTreeItem> {
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changeEmitter.event;

	constructor(private readonly database: PartInventoryDatabase) {}

	refresh(): void {
		this.changeEmitter.fire();
	}

	getTreeItem(element: CategoryTreeItem | PartTreeItem): vscode.TreeItem {
		return element;
	}

	getChildren(element?: CategoryTreeItem | PartTreeItem): Array<CategoryTreeItem | PartTreeItem> {
		if (!element) {
			return this.database.getCategories().map(category => this.categoryItem(category));
		}
		if (element instanceof PartTreeItem) {
			return [];
		}

		return [
			...this.database.getCategories(element.category.id).map(category => this.categoryItem(category)),
			...this.database.getParts(element.category.id).map(part => new PartTreeItem(part)),
		];
	}

	private categoryItem(category: Category): CategoryTreeItem {
		const hasChildren = this.database.hasCategoryChildren(category.id)
			|| this.database.getParts(category.id).length > 0;
		const item = new CategoryTreeItem(
			category,
			hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
			'partCategory',
		);
		item.command = {
			command: 'part-inventory.openCategory',
			title: 'Show Category Components',
			arguments: [item],
		};
		return item;
	}
}

const inventoryTreeMimeType = 'application/vnd.code.tree.part-inventory.item';

class InventoryDragAndDropController
implements vscode.TreeDragAndDropController<CategoryTreeItem | PartTreeItem> {
	readonly dragMimeTypes = [inventoryTreeMimeType];
	readonly dropMimeTypes = [inventoryTreeMimeType];

	constructor(
		private readonly database: PartInventoryDatabase,
		private readonly onChanged: () => void,
	) {}

	handleDrag(
		source: readonly (CategoryTreeItem | PartTreeItem)[],
		dataTransfer: vscode.DataTransfer,
	): void {
		if (source.length !== 1) {
			return;
		}

		const item = source[0];
		if (item instanceof CategoryTreeItem) {
			dataTransfer.set(inventoryTreeMimeType, new vscode.DataTransferItem({
				kind: 'category',
				id: item.category.id,
			}));
		} else if (item instanceof PartTreeItem) {
			dataTransfer.set(inventoryTreeMimeType, new vscode.DataTransferItem({
				kind: 'part',
				id: item.part.id,
			}));
		}
	}

	handleDrop(
		target: CategoryTreeItem | PartTreeItem | undefined,
		dataTransfer: vscode.DataTransfer,
		token: vscode.CancellationToken,
	): void {
		if (token.isCancellationRequested || !(target instanceof CategoryTreeItem)) {
			return;
		}
		const payload: unknown = dataTransfer.get(inventoryTreeMimeType)?.value;
		if (!isRecord(payload)
			|| (payload.kind !== 'category' && payload.kind !== 'part')
			|| typeof payload.id !== 'number'
			|| !Number.isSafeInteger(payload.id)) {
			return;
		}

		try {
			if (payload.kind === 'category') {
				this.database.moveCategory(payload.id, target.category.id);
			} else {
				this.database.movePartToCategory(payload.id, target.category.id);
			}
			this.onChanged();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Part Inventory: ${message}`);
		}
	}
}

class InventorySummaryProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changeEmitter.event;

	constructor(private readonly database: PartInventoryDatabase) {}

	refresh(): void {
		this.changeEmitter.fire();
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	getChildren(): vscode.TreeItem[] {
		const summary = this.database.getInventorySummary();
		return [
			this.createItem('Categories', summary.categoryCount, 'symbol-folder'),
			this.createItem('Components', summary.partCount, 'circuit-board'),
			this.createItem('Total units', summary.totalUnits, 'package'),
			this.createItem('Storage locations', summary.locationCount, 'location'),
		];
	}

	private createItem(label: string, value: number, icon: string): vscode.TreeItem {
		const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
		item.description = String(value);
		item.iconPath = new vscode.ThemeIcon(icon);
		return item;
	}
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	await vscode.workspace.fs.createDirectory(context.globalStorageUri);
	const database = new PartInventoryDatabase(
		vscode.Uri.joinPath(context.globalStorageUri, 'parts.sqlite').fsPath,
	);
	const categoriesProvider = new CategoryTreeProvider(database);
	const partsProvider = new PartsTreeProvider(database);
	const summaryProvider = new InventorySummaryProvider(database);

	function refreshViews(): void {
		categoriesProvider.refresh();
		partsProvider.refresh();
		summaryProvider.refresh();
		if (partPanel && activePartMode === 'category') {
			renderPartPanel();
		}
	}
	const dragAndDropController = new InventoryDragAndDropController(database, refreshViews);
	context.subscriptions.push(
		vscode.window.createTreeView('partInventory.summary', { treeDataProvider: summaryProvider }),
		vscode.window.createTreeView('partInventory.parts', {
			treeDataProvider: partsProvider,
			dragAndDropController,
		}),
		vscode.window.createTreeView('partInventory.categories', {
			treeDataProvider: categoriesProvider,
			dragAndDropController,
		}),
		{ dispose: () => database.close() },
	);

	let partPanel: vscode.WebviewPanel | undefined;
	let activePartId: number | undefined;
	let activeCategoryId: number | undefined;
	let activePartMode: 'details' | 'form' | 'category' = 'details';
	const renderPartPanel = (error?: string): void => {
		if (!partPanel) {
			return;
		}
		const part = activePartId === undefined ? undefined : database.getPart(activePartId);
		const categoryId = part?.categoryId ?? activeCategoryId;
		const category = categoryId === undefined ? undefined : database.getCategory(categoryId);
		const categoryName = category ? categoryPath(category) : 'Unknown category';
		partPanel.title = activePartMode === 'category'
			? category?.name ?? 'Category not found'
			: part?.partNumber ?? (activePartId === undefined ? 'Add Part' : 'Part not found');
		partPanel.webview.html = renderPartWebview(
			partPanel.webview,
			activePartMode,
			part,
			database.getAllCategories().map(item => ({ category: item, label: categoryPath(item) })),
			categoryName,
			activeCategoryId,
			randomBytes(16).toString('hex'),
			activePartMode === 'category' && category ? database.getParts(category.id) : [],
			error,
		);
	};

	const showPartPanel = (
		partId?: number,
		mode: 'details' | 'form' | 'category' = 'details',
		categoryId?: number,
	): void => {
		activePartId = partId;
		activeCategoryId = categoryId;
		activePartMode = mode;
		if (!partPanel) {
			const panel = vscode.window.createWebviewPanel(
				'partInventory.partDetails',
				'Part Inventory',
				vscode.ViewColumn.Active,
				{ enableScripts: true },
			);
			panel.iconPath = new vscode.ThemeIcon('circuit-board');
			partPanel = panel;
			context.subscriptions.push(
				panel,
				panel.onDidDispose(() => {
					if (partPanel === panel) {
						partPanel = undefined;
					}
				}),
				panel.webview.onDidReceiveMessage(async (message: unknown) => {
					if (!isRecord(message) || typeof message.type !== 'string') {
						return;
					}
					try {
						if (message.type === 'openPart') {
							if (typeof message.partId !== 'number' || !Number.isSafeInteger(message.partId)) {
								throw new Error('The selected component is invalid.');
							}
							const selectedPart = database.getPart(message.partId);
							if (!selectedPart) {
								throw new Error('The selected part no longer exists.');
							}
							activePartId = selectedPart.id;
							activeCategoryId = selectedPart.categoryId;
							activePartMode = 'details';
							renderPartPanel();
							return;
						}
						if (message.type === 'openDatasheet') {
							if (typeof message.partId !== 'number' || !Number.isSafeInteger(message.partId)) {
								throw new Error('The selected component is invalid.');
							}
							const selectedPart = database.getPart(message.partId);
							if (!selectedPart) {
								throw new Error('The selected part no longer exists.');
							}
							await vscode.commands.executeCommand(
								'part-inventory.openDatasheet',
								new PartTreeItem(selectedPart),
							);
							return;
						}
						if (message.type === 'edit') {
							if (activePartId === undefined || !database.getPart(activePartId)) {
								throw new Error('The selected part no longer exists.');
							}
							activePartMode = 'form';
							renderPartPanel();
							return;
						}
						if (message.type === 'cancel') {
							if (activePartId === undefined) {
								panel.dispose();
							} else {
								activePartMode = 'details';
								renderPartPanel();
							}
							return;
						}
						if (message.type !== 'save') {
							return;
						}

						if (typeof message.partNumber !== 'string'
							|| typeof message.packageName !== 'string'
							|| typeof message.location !== 'string'
							|| typeof message.datasheetPath !== 'string'
							|| typeof message.notes !== 'string'
							|| typeof message.categoryId !== 'number'
							|| !Number.isSafeInteger(message.categoryId)
							|| typeof message.quantity !== 'number'
							|| !Number.isSafeInteger(message.quantity)
							|| message.quantity < 0) {
							throw new Error('Part form data is invalid.');
						}
						const part: NewPart = {
							partNumber: message.partNumber,
							categoryId: message.categoryId,
							packageName: message.packageName,
							quantity: message.quantity,
							location: message.location,
							datasheetPath: message.datasheetPath,
							notes: message.notes,
						};
						if (activePartId === undefined) {
							activePartId = database.addPart(part);
						} else {
							database.updatePart(activePartId, part);
						}
						activeCategoryId = part.categoryId;
						activePartMode = 'details';
						refreshViews();
						renderPartPanel();
					} catch (error) {
						const messageText = error instanceof Error ? error.message : String(error);
						void panel.webview.postMessage({ type: 'error', message: messageText });
					}
				}),
			);
		} else {
			partPanel.reveal(vscode.ViewColumn.Active);
		}
		renderPartPanel();
	};

	const registerCommand = (
		command: string,
		callback: (argument?: unknown) => Promise<void>,
	): void => {
		context.subscriptions.push(vscode.commands.registerCommand(command, async (argument?: unknown) => {
			try {
				await callback(argument);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				void vscode.window.showErrorMessage(`Part Inventory: ${message}`);
			}
		}));
	};

	const chooseCategory = async (categories: Category[], placeHolder: string): Promise<Category | undefined> => {
		const selected = await vscode.window.showQuickPick(
			categories.map(category => ({
				label: categoryPath(category),
				description: `ID: ${category.id}`,
				category,
			})),
			{ placeHolder, matchOnDescription: true },
		);
		return selected?.category;
	};

	const categoryPath = (category: Category): string => {
		const path = [category.name];
		let parentId = category.parentId;
		while (parentId !== undefined) {
			const parent = database.getCategory(parentId);
			if (!parent) {
				break;
			}
			path.unshift(parent.name);
			parentId = parent.parentId;
		}
		return path.join(' / ');
	};

	const categoryFromArgument = (argument: unknown): Category | undefined => {
		if (argument instanceof CategoryTreeItem) {
			return argument.category;
		}
		return undefined;
	};

	const partFromArgument = (argument: unknown): Part | undefined => {
		if (argument instanceof PartTreeItem) {
			return argument.part;
		}
		return undefined;
	};

	const choosePart = async (argument: unknown): Promise<Part | undefined> => {
		const providedPart = partFromArgument(argument);
		if (providedPart) {
			return providedPart;
		}

		const parts = database.getParts();
		if (parts.length === 0) {
			void vscode.window.showInformationMessage('There are no parts to select.');
			return undefined;
		}
		const selected = await vscode.window.showQuickPick(
			parts.map(part => ({
				label: part.partNumber,
				description: `Qty: ${part.quantity} | ${part.packageName} | ${part.location}`,
				part,
			})),
			{ placeHolder: 'Select a part', matchOnDescription: true },
		);
		return selected?.part;
	};

	registerCommand('part-inventory.openPart', async (argument) => {
		const part = await choosePart(argument);
		if (part) {
			showPartPanel(part.id, 'details', part.categoryId);
		}
	});

	registerCommand('part-inventory.openCategory', async (argument) => {
		const category = categoryFromArgument(argument);
		if (!category) {
			throw new Error('The selected category is invalid.');
		}
		showPartPanel(undefined, 'category', category.id);
	});

	registerCommand('part-inventory.openDatasheet', async (argument) => {
		const part = await choosePart(argument);
		if (!part) {
			return;
		}
		const datasheetPath = normalizeDatasheetPath(part.datasheetPath);
		if (!datasheetPath) {
			void vscode.window.showInformationMessage(`No datasheet path is set for ${part.partNumber}.`);
			return;
		}

		let uri: vscode.Uri;
		if (/^file:/i.test(datasheetPath)) {
			uri = vscode.Uri.parse(datasheetPath);
			if (uri.scheme !== 'file') {
				throw new Error('Datasheet path must be a local file.');
			}
		} else if (isAbsolute(datasheetPath)) {
			uri = vscode.Uri.file(datasheetPath);
		} else {
			const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
			if (!workspaceFolder) {
				throw new Error('Open a workspace to resolve a relative datasheet path.');
			}
			uri = vscode.Uri.file(resolve(workspaceFolder.uri.fsPath, datasheetPath));
		}

		try {
			const stat = await vscode.workspace.fs.stat(uri);
			if ((stat.type & vscode.FileType.File) === 0) {
				void vscode.window.showInformationMessage(`Datasheet is not a file: ${datasheetPath}`);
				return;
			}
		} catch (error) {
			if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
				void vscode.window.showInformationMessage(`Datasheet not found: ${datasheetPath}`);
				return;
			}
			throw error;
		}

		if (uri.path.toLowerCase().endsWith('.pdf')) {
			if (!vscode.extensions.getExtension('tomoki1207.pdf')) {
				void vscode.window.showErrorMessage(
					'Install or enable the vscode-pdf extension to open PDF datasheets.',
				);
				return;
			}
			await vscode.commands.executeCommand(
				'vscode.openWith',
				uri,
				'pdf.preview',
				vscode.ViewColumn.Active,
			);
		} else {
			await vscode.commands.executeCommand('vscode.open', uri);
		}
	});

	const registerSearchCommand = (command: string): void => {
		registerCommand(command, async () => {
			if (database.getParts().length === 0) {
				void vscode.window.showInformationMessage('There are no parts to search.');
				return;
			}

			const quickPick = vscode.window.createQuickPick<vscode.QuickPickItem & { part: Part }>();
			quickPick.placeholder = 'Search by part number, category, package, location, datasheet, or notes';
			quickPick.matchOnDescription = true;
			quickPick.matchOnDetail = true;

			const updateItems = (value: string): void => {
				const matches = database.searchParts(value);
				quickPick.items = matches.map(part => {
					const category = database.getCategory(part.categoryId);
					return {
						label: part.partNumber,
						description: `Qty: ${part.quantity} | ${part.packageName} | ${part.location}`,
						detail: category ? `Category: ${categoryPath(category)}` : undefined,
						part,
					};
				});
			};

			updateItems('');
			quickPick.onDidChangeValue(updateItems);
			quickPick.onDidAccept(() => {
				const selected = quickPick.selectedItems[0];
				if (selected) {
					showPartPanel(selected.part.id, 'details', selected.part.categoryId);
				}
				quickPick.hide();
			});
			quickPick.onDidHide(() => quickPick.dispose());
			quickPick.show();
		});
	};

	registerSearchCommand('part-inventory.searchParts');
	registerSearchCommand('part-inventory.searchPart');

	registerCommand('part-inventory.backupDatabase', async () => {
		const uri = await vscode.window.showSaveDialog({
			title: 'Back Up Part Inventory',
			saveLabel: 'Save Backup',
			filters: { 'JSON files': ['json'] },
		});
		if (!uri) {
			return;
		}
		const backup = database.createBackup();
		await vscode.workspace.fs.writeFile(
			uri,
			new TextEncoder().encode(`${JSON.stringify(backup, null, 2)}\n`),
		);
		void vscode.window.showInformationMessage('Part Inventory backup saved.');
	});

	registerCommand('part-inventory.restoreDatabase', async () => {
		const [uri] = await vscode.window.showOpenDialog({
			title: 'Restore Part Inventory',
			openLabel: 'Select Backup',
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			filters: { 'JSON files': ['json'] },
		}) ?? [];
		if (!uri) {
			return;
		}
		const contents = await vscode.workspace.fs.readFile(uri);
		let backup: unknown;
		try {
			backup = JSON.parse(new TextDecoder().decode(contents));
		} catch {
			throw new Error('The selected file is not valid JSON.');
		}
		const confirmation = await vscode.window.showWarningMessage(
			'Restore this backup? It will replace all current categories and parts.',
			{ modal: true },
			'Restore',
		);
		if (confirmation !== 'Restore') {
			return;
		}
		database.restoreBackup(backup);
		refreshViews();
		if (partPanel) {
			renderPartPanel();
		}
		void vscode.window.showInformationMessage('Part Inventory restored from backup.');
	});

	registerCommand('part-inventory.addCategory', async (argument) => {
		const name = await vscode.window.showInputBox({
			prompt: 'Enter the category name',
			validateInput: value => value.trim() ? undefined : 'Category name is required.',
		});
		if (name === undefined) {
			return;
		}

		let parent = categoryFromArgument(argument);
		if (!parent) {
			const parentOptions = [
				{ label: 'Root category', category: undefined },
				...database.getAllCategories().map(category => ({
					label: categoryPath(category),
					category,
				})),
			];
			const selected = await vscode.window.showQuickPick(parentOptions, {
				placeHolder: 'Choose a parent category, or create a root category',
				matchOnDescription: true,
			});
			if (!selected) {
				return;
			}
			parent = selected.category;
		}

		database.addCategory(name, parent?.id);
		refreshViews();
	});

	registerCommand('part-inventory.deleteCategory', async (argument) => {
		const category = categoryFromArgument(argument)
			?? await chooseCategory(database.getAllCategories(), 'Select a category to delete');
		if (!category) {
			return;
		}
		const confirmation = await vscode.window.showWarningMessage(
			`Delete category "${category.name}"?`,
			{ modal: true },
			'Delete',
		);
		if (confirmation !== 'Delete') {
			return;
		}
		database.deleteCategory(category.id);
		refreshViews();
	});

	registerCommand('part-inventory.addPart', async (argument) => {
		const categories = database.getAllCategories();
		if (categories.length === 0) {
			void vscode.window.showInformationMessage('Add a category before adding a part.');
			return;
		}
		showPartPanel(undefined, 'form', categoryFromArgument(argument)?.id);
	});

	registerCommand('part-inventory.deletePart', async (argument) => {
		const part = await choosePart(argument);
		if (!part) {
			return;
		}
		const confirmation = await vscode.window.showWarningMessage(
			`Delete part "${part.partNumber}"?`,
			{ modal: true },
			'Delete',
		);
		if (confirmation !== 'Delete') {
			return;
		}
		database.deletePart(part.id);
		refreshViews();
		if (activePartId === part.id) {
			partPanel?.dispose();
		}
	});

	registerCommand('part-inventory.setPartQuantity', async (argument) => {
		const part = await choosePart(argument);
		if (!part) {
			return;
		}
		const quantityText = await vscode.window.showInputBox({
			prompt: `Set quantity for ${part.partNumber}`,
			value: String(part.quantity),
			validateInput: value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
				? undefined
				: 'Enter a non-negative whole number.',
		});
		if (quantityText === undefined) {
			return;
		}
		database.setPartQuantity(part.id, Number(quantityText));
		refreshViews();
		if (activePartId === part.id) {
			renderPartPanel();
		}
	});
}

export function deactivate(): void {}
