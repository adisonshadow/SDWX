/**
 * 线边库收发服务（业务层）
 *
 * 设计要点：
 * 1. **一笔流水 = 一个动作 = 一条零件明细**：不再把多选合并成一条流水，禁用逗号拼接 partCode。
 * 2. **件级/批次台账**：`LineStockItem` 以「来源工卡零件 + 件条码」为批次键；同一物料来自不同工卡的件分开记账。
 * 3. **状态独立**：收发状态写 `WorkCardPart.logisticsStatus` + `stockItemId`，与检测/处置状态 `status` 解耦。
 * 4. **单据闭环**：流水写 `workCardId / workCardPartId / stockItemId / reason / sourceDocType / sourceDocNo / targetStockId`，
 *    委外/报废/立库交接/盘点都能按单据反查。
 * 5. **服务端校验**：动作合法性、业务类型匹配、结存是否足够、是否重复登记都在这里判定；前端只做展示。
 * 6. **写序与补偿**：先改结存 → 写流水 → 更新零件状态；任一步失败按逆序补偿（EADAF 无事务）。
 */
import type { InventoryTransaction, LineStock, LineStockItem, OutsourceOrder, ScrapRecord, WorkCardPart } from '@fmms/shared';
import * as repo from '../eadaf/repositories.js';
import {
  LINE_ISSUE_APPROVE_PERMISSION,
  LINE_ISSUE_REQUEST_PERMISSION,
  userHasPermission,
} from '../auth/eadafPermissions.js';

// ============ 类型 ============

export type StockType = 'outsource_cache' | 'staging' | 'scrap';
export type BizType = 'warehouse' | 'outsource' | 'staging' | 'scrap';
export type RxAction =
  | 'OUTSOURCE_CACHE_IN'
  | 'STAGING_IN'
  | 'SCRAP_IN'
  | 'OUTSOURCE_SHIP'
  | 'OUTSOURCE_RETURN'
  | 'OUTSOURCE_ACCEPT'
  | 'LINE_ISSUE_REQUEST'
  | 'LINE_ISSUE_APPROVE'
  | 'LINE_ISSUE_REJECT'
  | 'LINE_ISSUE'
  | 'SCRAP_OUT'
  | 'WAREHOUSE_IN'
  | 'TRANSFER'
  | 'ADJUST_IN'
  | 'ADJUST_OUT';

export type RxDirection = 'in' | 'out' | 'transfer' | 'event';

export class InventoryError extends Error {
  constructor(
    message: string,
    readonly status = 409,
    readonly code = 'INVENTORY_CONFLICT',
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'InventoryError';
  }
}

interface ActionMeta {
  label: string;
  direction: RxDirection;
  /** in 的目标库 / out 的来源库；TRANSFER、WAREHOUSE_IN 由上下文决定 */
  stockType?: StockType;
  /** 允许的零件处置类型；不传 = 不校验 */
  businessTypes?: BizType[];
  /** 记账后的收发状态 */
  logisticsStatus: string;
  needsPart: boolean;
  sourceDocType: string;
}

export const RX_ACTIONS: Record<RxAction, ActionMeta> = {
  OUTSOURCE_CACHE_IN: {
    label: '入待委外缓存',
    direction: 'in',
    stockType: 'outsource_cache',
    businessTypes: ['outsource'],
    logisticsStatus: 'WAITING_OUTSOURCE',
    needsPart: true,
    sourceDocType: 'WORK_CARD',
  },
  STAGING_IN: {
    label: '入零件暂存',
    direction: 'in',
    stockType: 'staging',
    businessTypes: ['staging'],
    logisticsStatus: 'IN_STOCK',
    needsPart: true,
    sourceDocType: 'WORK_CARD',
  },
  SCRAP_IN: {
    label: '报废入库',
    direction: 'in',
    stockType: 'scrap',
    businessTypes: ['scrap'],
    logisticsStatus: 'SCRAPPED',
    needsPart: true,
    sourceDocType: 'SCRAP',
  },
  OUTSOURCE_SHIP: {
    label: '委外出库发运',
    direction: 'out',
    stockType: 'outsource_cache',
    businessTypes: ['outsource'],
    logisticsStatus: 'OUTSOURCED',
    needsPart: true,
    sourceDocType: 'OUTSOURCING',
  },
  OUTSOURCE_RETURN: {
    label: '委外返回验收',
    direction: 'in',
    stockType: 'staging',
    businessTypes: ['outsource'],
    logisticsStatus: 'RETURNED',
    needsPart: true,
    sourceDocType: 'OUTSOURCING',
  },
  OUTSOURCE_ACCEPT: {
    label: '委外复检合格接收',
    direction: 'event',
    businessTypes: ['outsource'],
    logisticsStatus: 'IN_STOCK',
    needsPart: true,
    sourceDocType: 'OUTSOURCING',
  },
  LINE_ISSUE_REQUEST: {
    label: '串件申请',
    direction: 'event',
    logisticsStatus: 'ISSUE_PENDING',
    needsPart: true,
    sourceDocType: 'LINE_ISSUE',
  },
  LINE_ISSUE_APPROVE: {
    label: '串件审批通过',
    direction: 'event',
    logisticsStatus: 'ISSUE_APPROVED',
    needsPart: true,
    sourceDocType: 'LINE_ISSUE',
  },
  LINE_ISSUE_REJECT: {
    label: '串件审批驳回',
    direction: 'event',
    logisticsStatus: 'IN_STOCK',
    needsPart: true,
    sourceDocType: 'LINE_ISSUE',
  },
  LINE_ISSUE: {
    label: '出库至产线',
    direction: 'out',
    logisticsStatus: 'ISSUED',
    needsPart: true,
    sourceDocType: 'WORK_CARD',
  },
  SCRAP_OUT: {
    label: '报废出库',
    direction: 'out',
    stockType: 'scrap',
    logisticsStatus: 'SCRAPPED_OUT',
    needsPart: true,
    sourceDocType: 'SCRAP',
  },
  WAREHOUSE_IN: {
    label: '立库交接',
    direction: 'out',
    businessTypes: ['warehouse', 'outsource'],
    logisticsStatus: 'TO_WAREHOUSE',
    needsPart: true,
    sourceDocType: 'HANDOVER',
  },
  TRANSFER: {
    label: '移库',
    direction: 'transfer',
    logisticsStatus: 'IN_STOCK',
    needsPart: true,
    sourceDocType: 'TRANSFER',
  },
  ADJUST_IN: {
    label: '盘盈/账面修正入库',
    direction: 'in',
    logisticsStatus: '',
    needsPart: false,
    sourceDocType: 'COUNT',
  },
  ADJUST_OUT: {
    label: '盘亏/账面修正出库',
    direction: 'out',
    logisticsStatus: '',
    needsPart: false,
    sourceDocType: 'COUNT',
  },
};

const INBOUND_ACTIONS: RxAction[] = ['OUTSOURCE_CACHE_IN', 'STAGING_IN', 'SCRAP_IN', 'OUTSOURCE_RETURN', 'TRANSFER'];
const STOCK_TYPE_LABELS: Record<StockType, string> = {
  outsource_cache: '待委外缓存',
  staging: '零件暂存',
  scrap: '报废',
};
const BIZ_TYPE_LABELS: Record<BizType, string> = {
  warehouse: '合格入立库',
  outsource: '待委外',
  staging: '零件暂存',
  scrap: '报废',
};

export function actionLabel(action?: string | null): string {
  if (!action) return '—';
  return RX_ACTIONS[action as RxAction]?.label ?? action;
}

export function isInboundAction(action?: string | null): boolean {
  return !!action && INBOUND_ACTIONS.includes(action as RxAction);
}

/** 按处置结果判断业务类型；大件是物理属性，另行用 isLargePart 判断 */
export function businessTypeOf(part: Pick<WorkCardPart, 'disposal_result'>): BizType {
  switch (part.disposal_result) {
    case 'scrap':
      return 'scrap';
    case 'outsource':
      return 'outsource';
    case 'qualified':
      return 'warehouse';
    default:
      return 'staging';
  }
}

export function isLargePart(
  part: Pick<WorkCardPart, 'category' | 'part_code'>,
  materials?: Map<string, repo.MaterialLite>,
): boolean {
  // 标签优先（SIZE_LARGE），nodeType 仅历史兜底；category 兜底旧数据
  const material = materials?.get(part.part_code);
  if (material) {
    const tags = String(material.tag_codes ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (tags.includes('SIZE_LARGE')) return true;
    if (material.node_type) return material.node_type === 'PART_LARGE';
  }
  const cat = String(part.category ?? '').toUpperCase();
  return cat === 'LARGE' || cat === 'PART_LARGE';
}

/** 协作件（委外加工）：标签 SRC_COLLAB 优先，nodeType 兜底 */
export function isCollaborationPart(
  part: Pick<WorkCardPart, 'part_code'>,
  materials?: Map<string, repo.MaterialLite>,
): boolean {
  const material = materials?.get(part.part_code);
  if (!material) return false;
  const tags = String(material.tag_codes ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tags.includes('SRC_COLLAB')) return true;
  return material.node_type === 'COLLABORATION';
}

// ============ DTO ============

export interface StockDTO {
  id: string;
  stock_code: string;
  stock_name: string;
  stock_type: StockType;
  location?: string | null;
}

export interface StockItemDTO {
  id?: string;
  stock_id: string;
  stock_type: StockType;
  stock_code?: string;
  location?: string | null;
  part_code: string;
  part_name?: string | null;
  quantity: number;
  barcode?: string | null;
  source_card_id?: string | null;
  source_part_id?: string | null;
  status?: string | null;
  unit?: string | null;
  bin_code?: string | null;
}

export interface TxDTO {
  id?: string;
  transaction_no: string;
  time: string;
  action?: string | null;
  label: string;
  direction: RxDirection | null;
  part_code: string;
  part_name?: string | null;
  quantity: number;
  unit?: string | null;
  stock_type: StockType | null;
  target_stock_type: StockType | null;
  stock_id?: string | null;
  target_stock_id?: string | null;
  operator?: string | null;
  work_card_id?: string | null;
  work_card_part_id?: string | null;
  stock_item_id?: string | null;
  source_doc_type?: string | null;
  source_doc_no?: string | null;
  note?: string | null;
}

export interface PartRxDTO extends WorkCardPart {
  business_type: BizType;
  is_large: boolean;
  in_stock: boolean;
  stock_type: StockType | null;
  last_action: RxAction | null;
  last_label: string | null;
  last_time: string | null;
  last_target: string | null;
}

export interface OverviewDTO {
  card_id: string;
  stocks: StockDTO[];
  stock_items: StockItemDTO[];
  parts: PartRxDTO[];
  transactions: TxDTO[];
  outsource_orders: Array<{
    id?: string;
    order_no: string;
    part_code?: string;
    part_name?: string;
    quantity?: number;
    status?: string;
    send_date?: string;
    receive_date?: string;
    accepted_at?: string;
  }>;
  /** 当前用户对串件申请/审批的权限（C6） */
  permissions?: { line_issue_request: boolean; line_issue_approve: boolean };
}

// ============ 上下文 ============

interface Actor {
  id?: string;
  name?: string;
  /** 用户 access token（C6 权限校验；不是应用令牌） */
  token?: string;
}

interface MovementInput {
  cardId: string;
  partId?: string;
  action: RxAction;
  quantity?: number;
  stockType?: StockType;
  targetStockType?: StockType;
  partCode?: string;
  partName?: string;
  note?: string;
  force?: boolean;
  sourceDocType?: string;
  sourceDocNo?: string;
  /** 用户令牌（C6：串件申请/审批权限校验用） */
  actorToken?: string;
}

interface Context {
  cardId: string;
  stocks: LineStock[];
  stockById: Map<string, LineStock>;
  parts: WorkCardPart[];
  /** 物料主数据（大件 nodeType / 默认货位） */
  materials: Map<string, repo.MaterialLite>;
  /** 本卡报废单（C1：报废入库时回填单号） */
  scraps: ScrapRecord[];
  /** 本卡委外单（C2：发运/返回/复检回写状态） */
  outsources: OutsourceOrder[];
  txsByPart: Map<string, InventoryTransaction[]>;
  lotsByStock: Map<string, LineStockItem[]>;
}

async function loadContext(cardId: string): Promise<Context> {
  const [stocks, parts, txs, materials, scraps, outsources] = await Promise.all([
    repo.lineStockRepo.list(),
    repo.workCardPartRepo.listByCard(cardId),
    repo.inventoryTxRepo.listByCard(cardId),
    repo.materialRepo.listAll().catch(() => [] as repo.MaterialLite[]),
    repo.scrapRepo.list({ workCardId: cardId }).catch(() => ({ items: [] as ScrapRecord[], total: 0 })),
    repo.outsourceRepo.list({ workCardId: cardId }).catch(() => ({ items: [] as OutsourceOrder[], total: 0 })),
  ]);
  const txsByPart = new Map<string, InventoryTransaction[]>();
  for (const tx of txs) {
    const key = tx.work_card_part_id ?? '';
    if (!key) continue;
    const list = txsByPart.get(key) ?? [];
    list.push(tx);
    txsByPart.set(key, list);
  }
  return {
    cardId,
    stocks: stocks.items,
    stockById: new Map(stocks.items.filter((s) => s.id).map((s) => [s.id as string, s])),
    parts: parts.items,
    materials: new Map(materials.map((m) => [m.material_no, m])),
    scraps: scraps.items.sort((a, b) => (b.scrap_time ?? '').localeCompare(a.scrap_time ?? '')),
    outsources: outsources.items,
    txsByPart,
    lotsByStock: new Map(),
  };
}

async function lotsOf(ctx: Context, stockId: string): Promise<LineStockItem[]> {
  const cached = ctx.lotsByStock.get(stockId);
  if (cached) return cached;
  const res = await repo.lineStockItemRepo.listByStock(stockId);
  ctx.lotsByStock.set(stockId, res.items);
  return res.items;
}

function stockByType(ctx: Context, type: StockType | undefined, what = '线边库'): LineStock {
  if (!type) throw new InventoryError(`缺少${what}类型`, 400);
  const hit = ctx.stocks.find((s) => s.stock_type === type);
  if (!hit?.id) throw new InventoryError(`未配置「${STOCK_TYPE_LABELS[type] ?? type}」${what}，请先在基础数据中建库`, 400);
  return hit;
}

function stockTypeOfStock(ctx: Context, stockId?: string | null): StockType | null {
  if (!stockId) return null;
  return ctx.stockById.get(stockId)?.stock_type ?? null;
}

/** 零件当前所在库：以「最近一次影响库存的流水」为准（审批事件不改库存，跳过） */
function currentStockType(ctx: Context, part: WorkCardPart): StockType | null {
  if (!part.id) return null;
  const list = [...(ctx.txsByPart.get(part.id) ?? [])].sort((a, b) =>
    (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''),
  );
  for (const tx of list) {
    const action = tx.reason as RxAction | undefined;
    if (action && RX_ACTIONS[action]?.direction === 'event') continue;
    if (!action || !isInboundAction(action)) return null;
    return stockTypeOfStock(ctx, action === 'TRANSFER' ? tx.target_stock_id : tx.stock_id);
  }
  return null;
}

function latestTx(ctx: Context, part: WorkCardPart): InventoryTransaction | null {
  if (!part.id) return null;
  const list = ctx.txsByPart.get(part.id) ?? [];
  if (list.length === 0) return null;
  return [...list].sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''))[0];
}

/** 批次匹配：来源零件行优先，其次件条码，最后才是无来源的物料级库存 */
function matchLot(
  lots: LineStockItem[],
  part: { part_code: string; barcode?: string; id?: string } | null,
  opts: { partCode?: string; stockItemId?: string },
): LineStockItem | null {
  if (opts.stockItemId) {
    const byId = lots.find((l) => l.id === opts.stockItemId);
    if (byId) return byId;
  }
  if (part) {
    if (part.id) {
      const byPart = lots.find((l) => l.source_part_id === part.id);
      if (byPart) return byPart;
    }
    if (part.barcode) {
      const byBarcode = lots.find((l) => l.barcode === part.barcode);
      if (byBarcode) return byBarcode;
    }
    return lots.find((l) => l.part_code === part.part_code && !l.source_part_id && !l.barcode) ?? null;
  }
  const code = opts.partCode;
  if (!code) return null;
  // 无零件上下文的账面修正只匹配「未分件」库存，避免污染某个工卡批次
  return lots.find((l) => l.part_code === code && !l.source_part_id) ?? null;
}

// ============ 记账 ============

function txTime(): string {
  return new Date().toISOString();
}

function txNo(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const rand = Math.random().toString(16).slice(2, 6).toUpperCase();
  return `TX-${stamp}-${rand}`;
}

async function addLotQuantity(
  ctx: Context,
  stockId: string,
  part: WorkCardPart | null,
  opts: {
    partCode?: string;
    partName?: string;
    quantity: number;
    unit?: string;
    barcode?: string;
    stockItemId?: string;
    status?: string;
    binCode?: string;
  },
): Promise<{ item: LineStockItem; created: boolean; before: number }> {
  const lots = await lotsOf(ctx, stockId);
  const hit = matchLot(lots, part, opts);
  if (hit?.id) {
    const before = hit.quantity ?? 0;
    const quantity = before + opts.quantity;
    await repo.lineStockItemRepo.update(hit.id, { quantity });
    hit.quantity = quantity;
    return { item: hit, created: false, before };
  }
  const created = await repo.lineStockItemRepo.create({
    stock_id: stockId,
    part_code: part?.part_code ?? opts.partCode ?? '',
    part_name: part?.part_name ?? opts.partName ?? opts.partCode,
    quantity: opts.quantity,
    barcode: part?.barcode ?? opts.barcode,
    // 账面修正（无零件上下文）不挂来源工卡，避免污染工卡追溯
    source_card_id: part?.work_card_id,
    source_part_id: part?.id,
    status: opts.status ?? 'IN_STOCK',
    unit: opts.unit,
    bin_code: opts.binCode,
  });
  lots.push(created);
  return { item: created, created: true, before: 0 };
}

async function removeLotQuantity(
  ctx: Context,
  stockId: string,
  part: WorkCardPart | null,
  opts: { quantity: number; partCode?: string; stockItemId?: string; allowMissing?: boolean },
): Promise<{ item: LineStockItem | null; before: number }> {
  const lots = await lotsOf(ctx, stockId);
  const hit = matchLot(lots, part, opts);
  if (!hit?.id) {
    if (opts.allowMissing) return { item: null, before: 0 };
    throw new InventoryError(
      `库存中没有该零件的结存（${part?.part_code ?? opts.partCode ?? '未知物料'}）；请先入库或核对批次`,
      409,
      'INVENTORY_NOT_FOUND',
    );
  }
  const before = hit.quantity ?? 0;
  if (before < opts.quantity) {
    throw new InventoryError(`库存不足：当前 ${before}，需要 ${opts.quantity}`, 409, 'INVENTORY_SHORTAGE', {
      available: before,
      required: opts.quantity,
    });
  }
  // 出清的行保留为 0（不再删除）：便于同一零件再次入库时复用同一批次行，也避免 uuid 字段无法置空
  await repo.lineStockItemRepo.update(hit.id, { quantity: before - opts.quantity });
  hit.quantity = before - opts.quantity;
  return { item: hit, before };
}

function validateState(ctx: Context, part: WorkCardPart, action: RxAction, meta: ActionMeta, force?: boolean): void {
  const latest = latestTx(ctx, part);
  if (latest && latest.reason === action) {
    throw new InventoryError(`该零件已登记「${meta.label}」，请勿重复操作`, 409, 'INVENTORY_DUPLICATE');
  }
  if (force) return;

  const inStock = currentStockType(ctx, part);
  if (meta.direction === 'in' && inStock) {
    throw new InventoryError(
      `该零件已在「${STOCK_TYPE_LABELS[inStock]}」，不能重复入库；如需换库请用「移库」`,
      409,
      'INVENTORY_ALREADY_IN_STOCK',
    );
  }
  if (meta.direction === 'transfer' && !inStock) {
    throw new InventoryError('该零件不在线边库，无法移库', 409, 'INVENTORY_NOT_IN_STOCK');
  }
  if (action === 'OUTSOURCE_RETURN' && latest?.reason !== 'OUTSOURCE_SHIP') {
    throw new InventoryError('该零件没有「委外出库发运」记录，不能做返回验收', 409, 'INVENTORY_BAD_SEQUENCE');
  }
  if (action === 'OUTSOURCE_SHIP' && inStock !== 'outsource_cache') {
    throw new InventoryError('该零件不在「待委外缓存」库，不能发运', 409, 'INVENTORY_BAD_STOCK');
  }
  if (action === 'SCRAP_OUT' && inStock !== 'scrap') {
    throw new InventoryError('该零件不在「报废」库，不能做报废出库', 409, 'INVENTORY_BAD_STOCK');
  }
  if (meta.direction === 'out' && action !== 'WAREHOUSE_IN' && !inStock) {
    throw new InventoryError('该零件不在线边库，无法出库', 409, 'INVENTORY_NOT_IN_STOCK');
  }
  if (action === 'WAREHOUSE_IN' && latest && !isInboundAction(latest.reason)) {
    throw new InventoryError('该零件已出库，不能重复做立库交接', 409, 'INVENTORY_BAD_SEQUENCE');
  }
  if (action === 'OUTSOURCE_ACCEPT' && latest?.reason !== 'OUTSOURCE_RETURN') {
    throw new InventoryError('该零件没有「委外返回验收」记录，不能做复检合格接收', 409, 'INVENTORY_BAD_SEQUENCE');
  }
  if (action === 'LINE_ISSUE_REQUEST') {
    if (!inStock) throw new InventoryError('该零件不在线边库，不能发起串件申请', 409, 'INVENTORY_NOT_IN_STOCK');
    if (latest?.reason === 'LINE_ISSUE_REQUEST') {
      throw new InventoryError('该零件已有串件申请待审批', 409, 'INVENTORY_ISSUE_PENDING');
    }
    if (latest?.reason === 'LINE_ISSUE_APPROVE') {
      throw new InventoryError('该零件串件申请已通过，请直接做出库', 409, 'INVENTORY_ISSUE_APPROVED');
    }
  }
  if ((action === 'LINE_ISSUE_APPROVE' || action === 'LINE_ISSUE_REJECT') && latest?.reason !== 'LINE_ISSUE_REQUEST') {
    throw new InventoryError('该零件没有待审批的串件申请', 409, 'INVENTORY_NO_ISSUE_REQUEST');
  }
  // C6：不允许「先出后补账」——串件出库前必须有审批通过记录
  if (action === 'LINE_ISSUE' && latest?.reason !== 'LINE_ISSUE_APPROVE') {
    throw new InventoryError('串件出库需先通过审批（不允许先出后补账）', 409, 'INVENTORY_NOT_APPROVED');
  }
}

function checkBusinessType(part: WorkCardPart, meta: ActionMeta, force?: boolean, note?: string): void {
  if (!meta.businessTypes) return;
  const actual = businessTypeOf(part);
  if (meta.businessTypes.includes(actual)) return;
  const allowed = meta.businessTypes.map((t) => BIZ_TYPE_LABELS[t]).join('、');
  if (!force) {
    throw new InventoryError(
      `该零件处置为「${BIZ_TYPE_LABELS[actual]}」，与动作「${meta.label}」不匹配（允许：${allowed}）；如确需执行请勾选“强制”并填写原因`,
      409,
      'INVENTORY_BIZ_MISMATCH',
      { actual, allowed: meta.businessTypes },
    );
  }
  if (!note?.trim()) {
    throw new InventoryError('强制操作必须填写原因', 400, 'INVENTORY_NOTE_REQUIRED');
  }
}

export interface MovementResult {
  transaction: InventoryTransaction;
  part: WorkCardPart | null;
  stock_items: StockItemDTO[];
}

/** C2：委外单状态回写（发运→委外中、返回→已返回、复检→已接受），不改库存 */
async function syncOutsource(
  ctx: Context,
  part: WorkCardPart,
  phase: 'IN_PROGRESS' | 'RETURNED' | 'ACCEPTED',
  actor?: Actor,
): Promise<void> {
  const now = new Date().toISOString();
  const hit =
    ctx.outsources.find((o) => o.part_code === part.part_code && o.outsource_status !== 'CANCELLED') ??
    ctx.outsources.find((o) => o.part_code === part.part_code);
  try {
    if (hit?.id) {
      const patch: Partial<OutsourceOrder> =
        phase === 'IN_PROGRESS'
          ? { outsource_status: 'in_progress', send_date: hit.send_date ?? now }
          : phase === 'RETURNED'
            ? { outsource_status: 'returned', send_date: hit.send_date ?? now, receive_date: now }
            : {
                outsource_status: 'completed',
                send_date: hit.send_date ?? now,
                receive_date: hit.receive_date ?? now,
                accepted_at: now,
              };
      await repo.outsourceRepo.update(hit.id, patch);
      Object.assign(hit, patch);
      return;
    }
    const created = await repo.outsourceRepo.create({
      order_no: `WW-${Date.now()}`,
      workCardId: ctx.cardId,
      part_code: part.part_code,
      part_name: part.part_name,
      quantity: part.quantity,
      outsource_status: phase === 'IN_PROGRESS' ? 'in_progress' : phase === 'RETURNED' ? 'returned' : 'completed',
      operator_name: actor?.name,
      send_date: phase === 'IN_PROGRESS' ? now : undefined,
      receive_date: phase === 'RETURNED' ? now : phase === 'ACCEPTED' ? now : undefined,
      accepted_at: phase === 'ACCEPTED' ? now : undefined,
    });
    ctx.outsources.push(created);
  } catch (e) {
    // 库存流水已经落库；委外单回写失败只告警，避免把已完成的实物操作回滚
    // eslint-disable-next-line no-console
    console.warn(`[inventory] 委外单状态回写失败（${part.part_code}/${phase}）: ${(e as Error).message}`);
  }
}

/** C6：串件申请/审批权限（EADAF 用户权限；SUPER_ADMIN 直通） */
async function assertLineIssuePermission(
  input: MovementInput,
  actor: Actor | undefined,
  target: 'request' | 'approve',
): Promise<void> {
  const code = target === 'request' ? LINE_ISSUE_REQUEST_PERMISSION : LINE_ISSUE_APPROVE_PERMISSION;
  const action = target === 'request' ? 'create' : 'update';
  const result = await userHasPermission(input.actorToken ?? actor?.token, actor?.id, code, action);
  if (!result.allowed) {
    throw new InventoryError(result.reason ?? `缺少权限 ${code}`, 403, 'PERMISSION_DENIED');
  }
}

function toStockItemDTO(ctx: Context, item: LineStockItem): StockItemDTO {
  const stock = item.stock_id ? ctx.stockById.get(item.stock_id) : undefined;
  return {
    id: item.id,
    stock_id: item.stock_id,
    stock_type: (stock?.stock_type ?? 'staging') as StockType,
    stock_code: stock?.stock_code,
    location: stock?.location ?? null,
    part_code: item.part_code,
    part_name: item.part_name ?? null,
    quantity: item.quantity,
    barcode: item.barcode ?? null,
    source_card_id: item.source_card_id ?? null,
    source_part_id: item.source_part_id ?? null,
    status: item.status ?? null,
    unit: item.unit ?? null,
    bin_code: item.bin_code ?? null,
  };
}

export async function recordMovement(
  input: MovementInput,
  actor?: Actor,
  shared?: Context,
): Promise<MovementResult> {
  const meta = RX_ACTIONS[input.action];
  if (!meta) throw new InventoryError(`不支持的动作: ${input.action}`, 400);
  if (!input.cardId) throw new InventoryError('缺少 card_id', 400);
  const ctx = shared ?? (await loadContext(input.cardId));

  // C6：串件申请/审批是两个独立权限（EADAF 权限配置）
  if (input.action === 'LINE_ISSUE_REQUEST') await assertLineIssuePermission(input, actor, 'request');
  if (input.action === 'LINE_ISSUE_APPROVE' || input.action === 'LINE_ISSUE_REJECT') {
    await assertLineIssuePermission(input, actor, 'approve');
  }

  let part: WorkCardPart | null = null;
  if (meta.needsPart) {
    if (!input.partId) throw new InventoryError(`动作「${meta.label}」必须指定 part_id`, 400);
    part = ctx.parts.find((p) => p.id === input.partId) ?? null;
    if (!part) throw new InventoryError('零件不属于该工卡', 404, 'PART_NOT_FOUND');
  } else if (input.partId) {
    part = ctx.parts.find((p) => p.id === input.partId) ?? null;
  }
  if (!meta.needsPart && !input.partCode) {
    throw new InventoryError('账面修正必须指定 part_code', 400);
  }
  if (!meta.needsPart && !input.note?.trim()) {
    throw new InventoryError('账面修正必须填写原因', 400, 'INVENTORY_NOTE_REQUIRED');
  }

  const quantity = Number(input.quantity ?? part?.quantity ?? 0);
  if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
    throw new InventoryError('数量必须为正整数', 400);
  }

  if (part) {
    checkBusinessType(part, meta, input.force, input.note);
    validateState(ctx, part, input.action, meta, input.force);
  }

  // 决定来源/目标库
  let sourceStock: LineStock | null = null;
  let targetStock: LineStock | null = null;
  if (meta.direction === 'in') {
    targetStock = stockByType(ctx, input.stockType ?? meta.stockType);
  } else if (meta.direction === 'out') {
    if (meta.stockType) {
      sourceStock = stockByType(ctx, meta.stockType);
      if (part) {
        const current = currentStockType(ctx, part);
        if (current && current !== meta.stockType) {
          throw new InventoryError(
            `该零件在「${STOCK_TYPE_LABELS[current]}」，不能在「${STOCK_TYPE_LABELS[meta.stockType]}」执行此动作`,
            409,
            'INVENTORY_BAD_STOCK',
          );
        }
      }
    } else if (part && input.action !== 'WAREHOUSE_IN') {
      const current = currentStockType(ctx, part);
      sourceStock = current ? stockByType(ctx, current) : null;
    } else if (input.action === 'WAREHOUSE_IN' && part) {
      const current = currentStockType(ctx, part);
      sourceStock = current ? stockByType(ctx, current) : null;
    } else {
      sourceStock = stockByType(ctx, input.stockType);
    }
  } else if (meta.direction === 'transfer') {
    if (!part) throw new InventoryError('移库必须指定零件', 400);
    const current = currentStockType(ctx, part);
    if (!current) throw new InventoryError('该零件不在线边库，无法移库', 409, 'INVENTORY_NOT_IN_STOCK');
    sourceStock = stockByType(ctx, current);
    targetStock = stockByType(ctx, input.targetStockType);
    if (sourceStock.id === targetStock.id) {
      throw new InventoryError('移库目标库不能与来源库相同', 400, 'INVENTORY_BAD_TARGET');
    }
  }
  // direction === 'event'：只记录审批/接收事件，不动库存

  const unit = (part as WorkCardPart & { unit?: string })?.unit ?? undefined;
  // C9：货位默认取 IPS 物料主数据（Material.binCode），入库时写入库存明细
  const material = part ? ctx.materials.get(part.part_code) : undefined;
  const binCode = material?.bin_code;
  const stockChanges: Array<() => Promise<void>> = [];
  let movedItem: LineStockItem | null = null;

  // 1) 结存变更
  if (meta.direction === 'in' && targetStock?.id) {
    const added = await addLotQuantity(ctx, targetStock.id, part, {
      partCode: input.partCode,
      partName: input.partName,
      quantity,
      unit,
      barcode: part?.barcode,
      status: input.action === 'OUTSOURCE_RETURN' ? 'PENDING_INSPECT' : 'IN_STOCK',
      binCode,
    });
    movedItem = added.item;
    stockChanges.push(async () => {
      if (added.created && added.item?.id) await repo.lineStockItemRepo.remove(added.item.id);
      else if (added.item?.id) await repo.lineStockItemRepo.update(added.item.id, { quantity: added.before });
    });
  } else if (meta.direction === 'out' && sourceStock?.id) {
    const sourceStockId = sourceStock.id;
    const removed = await removeLotQuantity(ctx, sourceStockId, part, {
      quantity,
      partCode: input.partCode,
      stockItemId: part?.stock_item_id || undefined,
      allowMissing: input.action === 'WAREHOUSE_IN',
    });
    movedItem = removed.item;
    const removedItem = removed.item;
    if (removedItem?.id) {
      stockChanges.push(async () => {
        await repo.lineStockItemRepo.update(removedItem.id as string, { quantity: removed.before });
      });
    }
  } else if (meta.direction === 'transfer' && sourceStock?.id && targetStock?.id) {
    const sourceStockId = sourceStock.id;
    const removed = await removeLotQuantity(ctx, sourceStockId, part, {
      quantity,
      stockItemId: part?.stock_item_id || undefined,
    });
    const added = await addLotQuantity(ctx, targetStock.id, part, { quantity, unit, barcode: part?.barcode, binCode });
    movedItem = added.item;
    const removedItem = removed.item;
    stockChanges.push(async () => {
      if (added.created && added.item?.id) await repo.lineStockItemRepo.remove(added.item.id);
      else if (added.item?.id) await repo.lineStockItemRepo.update(added.item.id, { quantity: added.before });
      if (removedItem?.id) {
        await repo.lineStockItemRepo.update(removedItem.id, { quantity: removed.before });
      }
    });
  }

  // 2) 写流水
  const time = txTime();
  const transactionType = meta.direction === 'in' ? 'stock_in' : meta.direction === 'out' ? 'stock_out' : 'transfer';
  const note = input.note?.trim();
  // C1：报废入账由收发实物确认，回填对应报废单号（没有报废单则留空，不阻断）
  let sourceDocNo = input.sourceDocNo;
  if (!sourceDocNo && input.action === 'SCRAP_IN' && part) {
    sourceDocNo = ctx.scraps.find((s) => s.part_code === part.part_code)?.scrap_no;
  }
  let tx: InventoryTransaction;
  try {
    tx = await repo.inventoryTxRepo.create({
      transaction_no: txNo(),
      stock_id: meta.direction === 'in' ? targetStock?.id : sourceStock?.id,
      target_stock_id: meta.direction === 'transfer' ? targetStock?.id : undefined,
      part_code: part?.part_code ?? input.partCode ?? '',
      part_name: part?.part_name ?? input.partName,
      transaction_type: transactionType,
      quantity,
      unit,
      operator_id: actor?.id,
      operator_name: actor?.name,
      transaction_time: time,
      work_card_id: ctx.cardId,
      work_card_part_id: part?.id,
      stock_item_id: movedItem?.id,
      source_doc_type: input.sourceDocType ?? meta.sourceDocType,
      source_doc_no: sourceDocNo,
      reason: input.action,
      related_barcode: part?.barcode,
      remark: note ? `${meta.label}：${note}` : meta.label,
    });
  } catch (e) {
    for (const revert of stockChanges.reverse()) {
      await revert().catch(() => undefined);
    }
    throw e;
  }

  // C2：委外单状态随收发动作回写（发运→委外中、返回→已返回、复检→已接受）
  if (part) {
    if (input.action === 'OUTSOURCE_SHIP') await syncOutsource(ctx, part, 'IN_PROGRESS', actor);
    else if (input.action === 'OUTSOURCE_RETURN') await syncOutsource(ctx, part, 'RETURNED', actor);
    else if (input.action === 'OUTSOURCE_ACCEPT') await syncOutsource(ctx, part, 'ACCEPTED', actor);
  }

  // 3) 更新零件收发状态（去规范化；失败只告警，账以流水为准）
  if (part?.id) {
    const nextStatus = meta.logisticsStatus || part.logistics_status || 'PENDING';
    const patch: Partial<WorkCardPart> = { logistics_status: nextStatus };
    // 出库时也写最近一次关联的库存明细（该行已清零但保留），避免把 uuid 字段写 null
    if (movedItem?.id) patch.stock_item_id = movedItem.id;
    try {
      await repo.workCardPartRepo.update(part.id, patch);
      part.logistics_status = nextStatus;
      if (patch.stock_item_id) part.stock_item_id = patch.stock_item_id;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(`[inventory] 零件收发状态回写失败（已记账）: ${(e as Error).message}`);
    }
  }

  // 更新上下文，便于批量操作时后续动作看到最新状态
  if (part?.id) {
    const list = ctx.txsByPart.get(part.id) ?? [];
    list.push(tx);
    ctx.txsByPart.set(part.id, list);
  }

  const touched = sourceStock?.id ?? targetStock?.id;
  const stockItems = touched ? (await lotsOf(ctx, touched)).map((i) => toStockItemDTO(ctx, i)) : [];
  return { transaction: tx, part, stock_items: stockItems };
}

// ============ 查询 ============

const LEGACY_TX_LABELS: Record<string, string> = {
  stock_in: '入库（历史）',
  stock_out: '出库（历史）',
  transfer: '库内转移（历史）',
};

export function toTxDTO(ctx: Context, tx: InventoryTransaction): TxDTO {
  const sourceType = stockTypeOfStock(ctx, tx.stock_id);
  const targetType = stockTypeOfStock(ctx, tx.target_stock_id);
  const action = (tx.reason ?? null) as RxAction | null;
  const direction: RxDirection | null = action && RX_ACTIONS[action]
    ? RX_ACTIONS[action].direction
    : tx.transaction_type === 'stock_in'
      ? 'in'
      : tx.transaction_type === 'stock_out'
        ? 'out'
        : tx.transaction_type === 'transfer'
          ? 'transfer'
          : null;
  const noteMatch = /：([\s\S]+)$/.exec(tx.remark ?? '');
  return {
    id: tx.id,
    transaction_no: tx.transaction_no,
    time: tx.transaction_time,
    action,
    label: action ? actionLabel(action) : (LEGACY_TX_LABELS[tx.transaction_type] ?? tx.transaction_type),
    direction,
    part_code: tx.part_code,
    part_name: tx.part_name ?? null,
    quantity: tx.quantity,
    unit: tx.unit ?? null,
    stock_type: sourceType,
    target_stock_type: targetType,
    stock_id: tx.stock_id ?? null,
    target_stock_id: tx.target_stock_id ?? null,
    operator: tx.operator_name ?? null,
    work_card_id: tx.work_card_id ?? null,
    work_card_part_id: tx.work_card_part_id ?? null,
    stock_item_id: tx.stock_item_id ?? null,
    source_doc_type: tx.source_doc_type ?? null,
    source_doc_no: tx.source_doc_no ?? null,
    note: noteMatch ? noteMatch[1] : null,
  };
}

function toPartRxDTO(ctx: Context, part: WorkCardPart): PartRxDTO {
  const latest = latestTx(ctx, part);
  const inStockType = currentStockType(ctx, part);
  const biz = businessTypeOf(part);
  return {
    ...part,
    business_type: biz,
    is_large: isLargePart(part, ctx.materials),
    in_stock: !!inStockType,
    stock_type: inStockType,
    last_action: (latest?.reason as RxAction | undefined) ?? null,
    last_label: latest ? actionLabel(latest.reason) : null,
    last_time: latest?.transaction_time ?? null,
    last_target: latest
      ? stockTypeOfStock(ctx, latest.reason === 'TRANSFER' ? latest.target_stock_id : latest.stock_id)
      : null,
  };
}

export async function buildOverview(
  cardId: string,
  actor?: { id?: string; token?: string },
): Promise<OverviewDTO> {
  const ctx = await loadContext(cardId);
  const items = await repo.lineStockItemRepo.listAll();
  const outsources = { items: ctx.outsources };
  // C6：把当前用户的串件权限带回页面，用于按钮显隐（后端仍会再校验一次）
  let permissions: OverviewDTO['permissions'];
  if (actor?.id && actor.token) {
    const [req, appr] = await Promise.all([
      userHasPermission(actor.token, actor.id, LINE_ISSUE_REQUEST_PERMISSION, 'create'),
      userHasPermission(actor.token, actor.id, LINE_ISSUE_APPROVE_PERMISSION, 'update'),
    ]);
    permissions = { line_issue_request: req.allowed, line_issue_approve: appr.allowed };
  }
  const txs = [...ctx.txsByPart.values()].flat();
  const stocks: StockDTO[] = ctx.stocks
    .filter((s) => s.id)
    .map((s) => ({
      id: s.id as string,
      stock_code: s.stock_code,
      stock_name: s.stock_name,
      stock_type: (s.stock_type ?? 'staging') as StockType,
      location: s.location ?? null,
    }));
  const stockItems = items.items
    .filter((i) => i.stock_id && ctx.stockById.has(i.stock_id) && (i.quantity ?? 0) > 0)
    .map((i) => toStockItemDTO(ctx, i));
  return {
    card_id: cardId,
    stocks,
    stock_items: stockItems,
    parts: ctx.parts.map((p) => toPartRxDTO(ctx, p)),
    transactions: txs
      .sort((a, b) => (b.transaction_time ?? '').localeCompare(a.transaction_time ?? ''))
      .map((t) => toTxDTO(ctx, t)),
    outsource_orders: outsources.items.map((o) => ({
      id: o.id,
      order_no: o.order_no,
      part_code: o.part_code,
      part_name: o.part_name,
      quantity: o.quantity,
      status: o.outsource_status,
      send_date: o.send_date,
      receive_date: o.receive_date,
      accepted_at: o.accepted_at,
    })),
    permissions,
  };
}

export async function listTransactions(params: {
  cardId?: string;
  stockType?: StockType;
  limit?: number;
}): Promise<TxDTO[]> {
  const stocks = await repo.lineStockRepo.list();
  const ctx: Context = {
    cardId: params.cardId ?? '',
    stocks: stocks.items,
    stockById: new Map(stocks.items.filter((s) => s.id).map((s) => [s.id as string, s])),
    parts: [],
    materials: new Map(),
    scraps: [],
    outsources: [],
    txsByPart: new Map(),
    lotsByStock: new Map(),
  };
  const list = params.cardId
    ? await repo.inventoryTxRepo.listByCard(params.cardId)
    : await repo.inventoryTxRepo.listRecent(params.limit ?? 100);
  const dtos = list.map((t) => toTxDTO(ctx, t));
  const filtered = params.stockType
    ? dtos.filter((t) => t.stock_type === params.stockType || t.target_stock_type === params.stockType)
    : dtos;
  return filtered.slice(0, params.limit ?? 100);
}

// ============ 立库交接 ============

export interface HandoverResult {
  task: { id?: string; taskNo: string };
  movements: MovementResult[];
}

export async function handoverToWarehouse(
  input: { cardId: string; partIds: string[]; stationCode?: string; note?: string; force?: boolean },
  actor?: Actor,
): Promise<HandoverResult> {
  if (!input.cardId) throw new InventoryError('缺少 card_id', 400);
  if (!input.partIds?.length) throw new InventoryError('请选择要交接的零件', 400);

  const ctx = await loadContext(input.cardId);
  // 先整体校验，避免创建任务后中途失败
  for (const partId of input.partIds) {
    const part = ctx.parts.find((p) => p.id === partId);
    if (!part) throw new InventoryError(`零件不属于该工卡: ${partId}`, 404, 'PART_NOT_FOUND');
    checkBusinessType(part, RX_ACTIONS.WAREHOUSE_IN, input.force, input.note);
    validateState(ctx, part, 'WAREHOUSE_IN', RX_ACTIONS.WAREHOUSE_IN, input.force);
  }

  const taskNo = `AGV-${Date.now()}`;
  const task = await repo.agvTaskRepo.create({
    taskNo,
    fromStation: input.stationCode || 'OP04',
    toStation: 'WS-STORE-01',
    workCardId: input.cardId,
    status: 'pending',
  });

  const movements: MovementResult[] = [];
  for (const partId of input.partIds) {
    movements.push(
      await recordMovement(
        {
          cardId: input.cardId,
          partId,
          action: 'WAREHOUSE_IN',
          note: input.note,
          force: input.force,
          sourceDocType: 'HANDOVER',
          sourceDocNo: taskNo,
        },
        actor,
        ctx,
      ),
    );
  }
  return { task: { id: task.id, taskNo }, movements };
}
