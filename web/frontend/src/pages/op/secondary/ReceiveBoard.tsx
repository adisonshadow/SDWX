/**
 * ReceiveBoard — 收发副屏（OP04）
 *
 * 与旧实现的区别（2026-11 线边库整改）：
 * - 收发状态来自服务端流水（`PartRxDTO`），不再借用 `WorkCardPart.status`；
 * - 一笔请求只记一个零件，不再把多选合并成一条流水/逗号编码；
 * - 数量一律以服务端返回为准，不做本地加减；
 * - 动作显式传 code（direction 由后端定），不再用中文动作名正则猜方向；
 * - 流水、目标、单据号都入库，页面读服务端流水；
 * - 出库/移库按「批次（来源工卡零件 + 条码）」操作，支持扫码/关键字定位；
 * - 立库交接生成 AGV 任务并把交接单号写进流水。
 */
import { useCallback, useEffect, useMemo, useState, type Key, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType, TableProps } from 'antd/es/table';
import { useOPHeader } from '../../../layout/OPHeaderContext';
import { useOpCardHeaderActions } from '../../../hooks/useOpCardHeaderActions';
import { useLocalConfig } from '../../../hooks/useLocalConfig';
import {
  createInventoryMovement,
  fetchInventoryTransactions,
  fetchReceiveOverview,
  handoverToWarehouse,
  type InventoryTxDTO,
  type PartRxDTO,
  type ReceiveOverview,
  type RxActionCode,
  type StockItemDTO,
} from '../../../api/opApi';

const { Paragraph, Text } = Typography;
const { TextArea } = Input;

type BizType = 'warehouse' | 'outsource' | 'staging' | 'scrap';

const BIZ_LABELS: Record<BizType, string> = {
  warehouse: '合格入立库',
  outsource: '待委外',
  staging: '零件暂存',
  scrap: '报废',
};

const BIZ_COLORS: Record<BizType, string> = {
  warehouse: 'success',
  outsource: 'blue',
  staging: 'processing',
  scrap: 'error',
};

const STOCK_TYPE_ORDER = ['outsource_cache', 'staging', 'scrap'] as const;
const STOCK_TYPE_LABELS: Record<string, string> = {
  outsource_cache: '待委外缓存',
  staging: '零件暂存（待处理）',
  scrap: '报废',
};

const ACTION_LABELS: Record<RxActionCode, string> = {
  OUTSOURCE_CACHE_IN: '入待委外缓存',
  STAGING_IN: '入零件暂存',
  SCRAP_IN: '报废入库',
  OUTSOURCE_SHIP: '委外出库发运',
  OUTSOURCE_RETURN: '委外返回验收',
  OUTSOURCE_ACCEPT: '委外复检合格接收',
  LINE_ISSUE_REQUEST: '串件申请',
  LINE_ISSUE_APPROVE: '串件审批通过',
  LINE_ISSUE_REJECT: '串件审批驳回',
  LINE_ISSUE: '串件出库至产线',
  SCRAP_OUT: '报废出库',
  WAREHOUSE_IN: '立库交接',
  TRANSFER: '移库',
  ADJUST_IN: '盘盈/修正入库',
  ADJUST_OUT: '盘亏/修正出库',
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: '待收发',
  IN_STOCK: '在库',
  WAITING_OUTSOURCE: '待委外',
  OUTSOURCED: '已发运',
  RETURNED: '已返回待复检',
  SCRAPPED: '已报废入库',
  SCRAPPED_OUT: '已报废出库',
  TO_WAREHOUSE: '已入立库',
  ISSUED: '已出库至产线',
  ISSUE_PENDING: '串件待审批',
  ISSUE_APPROVED: '串件已批准',
};

const BIZ_IN_ACTION: Partial<Record<BizType, RxActionCode>> = {
  outsource: 'OUTSOURCE_CACHE_IN',
  staging: 'STAGING_IN',
  scrap: 'SCRAP_IN',
};

const OUT_OPTIONS: Record<string, Array<{ value: RxActionCode; label: string }>> = {
  staging: [
    { value: 'LINE_ISSUE', label: '串件出库（需审批）' },
    { value: 'WAREHOUSE_IN', label: '立库交接' },
  ],
  outsource_cache: [
    { value: 'OUTSOURCE_SHIP', label: '委外发运' },
    { value: 'WAREHOUSE_IN', label: '立库交接' },
  ],
  scrap: [{ value: 'SCRAP_OUT', label: '报废出库' }],
};

const OUTSOURCE_STATUS_LABELS: Record<string, string> = {
  ISSUED: '已发出',
  IN_PROGRESS: '委外中',
  RETURNED: '已返回',
  ACCEPTED: '已接受',
  CANCELLED: '已取消',
  pending: '待发出',
  sent: '已发出',
  received: '已返回',
  completed: '已完成',
  cancelled: '已取消',
};

function keyOf(part: PartRxDTO): string {
  return part.id ?? part.part_code;
}

function stockLabel(type?: string | null): string {
  if (!type) return '—';
  return STOCK_TYPE_LABELS[type] ?? type;
}

function fmtTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusTag(part: PartRxDTO): ReactNode {
  const status = part.logistics_status ?? 'PENDING';
  const label = STATUS_LABELS[status] ?? status;
  const color =
    status === 'PENDING'
      ? 'default'
      : status === 'OUTSOURCED' || status === 'ISSUED'
        ? 'blue'
        : status === 'TO_WAREHOUSE'
          ? 'success'
          : status.startsWith('SCRAP')
            ? 'error'
            : 'processing';
  return <Tag color={color}>{label}</Tag>;
}

function canApplyIn(part: PartRxDTO, action: RxActionCode): boolean {
  return !part.in_stock && BIZ_IN_ACTION[part.business_type] === action;
}

interface BatchOptions {
  note?: string;
  force?: boolean;
}

export default function ReceiveBoard({ cardId }: { cardId: string }) {
  const { message, modal } = App.useApp();
  const { rightButtons, agvModal } = useOpCardHeaderActions(cardId);
  const { config } = useLocalConfig();
  useOPHeader({ title: '收发作业工作台', isPutTitleLeft: true, rightButtons });

  const [overview, setOverview] = useState<ReceiveOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [txScope, setTxScope] = useState<'card' | 'all'>('card');
  const [allTx, setAllTx] = useState<InventoryTxDTO[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await fetchReceiveOverview(cardId));
    } catch (e) {
      message.error(`线边库加载失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [cardId, message]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (txScope !== 'all') {
      setAllTx(null);
      return;
    }
    let alive = true;
    fetchInventoryTransactions({ limit: 100 })
      .then((res) => {
        if (alive) setAllTx(res.items);
      })
      .catch((e: Error) => message.error(`流水加载失败：${e.message}`));
    return () => {
      alive = false;
    };
  }, [txScope, message]);

  const parts = useMemo(() => overview?.parts ?? [], [overview]);

  const reportFailures = useCallback(
    (failures: string[]) => {
      if (failures.length === 0) return;
      modal.error({
        title: `${failures.length} 个零件未完成`,
        width: 560,
        content: (
          <div style={{ maxHeight: 260, overflow: 'auto' }}>
            {failures.map((f) => (
              <div key={f} style={{ marginBottom: 6 }}>
                {f}
              </div>
            ))}
          </div>
        ),
      });
    },
    [modal],
  );

  /** 批量登记（逐件请求；失败逐条汇总，不隐藏） */
  const runBatch = useCallback(
    async (rows: PartRxDTO[], action: RxActionCode, opts?: BatchOptions): Promise<string[]> => {
      const failures: string[] = [];
      let ok = 0;
      setBusy(true);
      try {
        for (const row of rows) {
          if (!row.id) {
            failures.push(`${row.part_name || row.part_code}：缺少零件 id，无法登记`);
            continue;
          }
          try {
            await createInventoryMovement({
              card_id: cardId,
              part_id: row.id,
              action,
              note: opts?.note,
              force: opts?.force,
            });
            ok += 1;
          } catch (e) {
            failures.push(`${row.part_name || row.part_code}：${(e as Error).message}`);
          }
        }
      } finally {
        setBusy(false);
        await load();
      }
      if (ok > 0) message.success(`已登记 ${ok} 件（${ACTION_LABELS[action]}）`);
      reportFailures(failures);
      return failures;
    },
    [cardId, load, message, reportFailures],
  );

  /** 单件动作（出库/移库/修正） */
  const runOne = useCallback(
    async (body: {
      partId?: string;
      partCode?: string;
      partName?: string;
      action: RxActionCode;
      quantity?: number;
      stockType?: string;
      targetStockType?: string;
      note?: string;
      force?: boolean;
    }) => {
      setBusy(true);
      try {
        await createInventoryMovement({
          card_id: cardId,
          part_id: body.partId,
          part_code: body.partCode,
          part_name: body.partName,
          action: body.action,
          quantity: body.quantity,
          stock_type: body.stockType,
          target_stock_type: body.targetStockType,
          note: body.note,
          force: body.force,
        });
        message.success(ACTION_LABELS[body.action]);
        await load();
      } finally {
        setBusy(false);
      }
    },
    [cardId, load, message],
  );

  /** 立库交接（批量 + AGV 任务） */
  const runHandover = useCallback(
    async (partIds: string[], note?: string, force?: boolean) => {
      setBusy(true);
      try {
        const res = await handoverToWarehouse({
          card_id: cardId,
          part_ids: partIds,
          station_code: config?.selected_station_code,
          note,
          force,
        });
        message.success(`已登记 ${partIds.length} 件入立库，转运任务 ${res.task.taskNo}`);
        await load();
      } finally {
        setBusy(false);
      }
    },
    [cardId, config?.selected_station_code, load, message],
  );

  const txRows = txScope === 'all' ? allTx : overview?.transactions ?? null;

  return (
    <>
      <div className="op-body">
        {!loading && overview && overview.stocks.length === 0 ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="线边库未初始化"
            description="EADAF 里没有线边库（LineStock）记录，请先执行种子数据或基础数据初始化。"
          />
        ) : null}
        <Tabs
          size="large"
          items={[
            {
              key: 'job',
              label: '工卡作业',
              children: (
                <JobTab
                  parts={parts}
                  busy={busy}
                  loading={loading}
                  onBatch={runBatch}
                />
              ),
            },
            {
              key: 'stock',
              label: '线边库',
              children: (
                <StockTab
                  overview={overview}
                  busy={busy}
                  loading={loading}
                  txScope={txScope}
                  onTxScopeChange={setTxScope}
                  transactions={txRows}
                  onOne={runOne}
                />
              ),
            },
            {
              key: 'outsource',
              label: '委外收发',
              children: <OutsourceTab parts={parts} overview={overview} busy={busy} onBatch={runBatch} />,
            },
            {
              key: 'warehouse',
              label: '立库交接',
              children: (
                <WarehouseTab
                  parts={parts}
                  overview={overview}
                  busy={busy}
                  onHandover={runHandover}
                />
              ),
            },
          ]}
        />
      </div>
      {agvModal}
    </>
  );
}

/* ========== Tab 1 工卡作业 ========== */

function JobTab({
  parts,
  busy,
  loading,
  onBatch,
}: {
  parts: PartRxDTO[];
  busy: boolean;
  loading: boolean;
  onBatch: (rows: PartRxDTO[], action: RxActionCode, opts?: BatchOptions) => Promise<string[]>;
}) {
  const { message } = App.useApp();
  const [selected, setSelected] = useState<Key[]>([]);
  const [action, setAction] = useState<RxActionCode | null>(null);
  const [note, setNote] = useState('');
  const [force, setForce] = useState(false);

  useEffect(() => {
    setSelected([]);
  }, [parts.length]);

  const selectedRows = useMemo(
    () => parts.filter((p) => selected.includes(keyOf(p))),
    [parts, selected],
  );
  const pendingCount = parts.filter((p) => !p.in_stock && (p.logistics_status ?? 'PENDING') === 'PENDING').length;
  const inStockCount = parts.filter((p) => p.in_stock).length;

  const openAction = (next: RxActionCode) => {
    if (selectedRows.length === 0) return;
    setNote('');
    setForce(false);
    setAction(next);
  };

  const columns: ColumnsType<PartRxDTO> = [
    { title: '零件编号', dataIndex: 'part_code', width: 150, ellipsis: true },
    { title: '名称', dataIndex: 'part_name', width: 170, ellipsis: true },
    { title: '条码', dataIndex: 'barcode', width: 170, ellipsis: true, render: (v?: string) => v || '—' },
    { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
    {
      title: '处置',
      dataIndex: 'business_type',
      width: 110,
      align: 'center',
      render: (t: BizType, row) => (
        <Space size={4} wrap>
          <Tag color={BIZ_COLORS[t]}>{BIZ_LABELS[t]}</Tag>
          {row.is_large ? <Tag color="gold">大件</Tag> : null}
        </Space>
      ),
    },
    {
      title: '收发状态',
      key: 'rx',
      width: 150,
      render: (_, row) => (
        <Space size={4} wrap>
          {statusTag(row)}
          {row.last_time ? <Text type="secondary" style={{ fontSize: 12 }}>{fmtTime(row.last_time)}</Text> : null}
        </Space>
      ),
    },
    {
      title: '所在库',
      dataIndex: 'stock_type',
      width: 120,
      render: (v: string | null) => (v ? <Tag>{stockLabel(v)}</Tag> : '—'),
    },
  ];

  const rowSelection: TableProps<PartRxDTO>['rowSelection'] = {
    selectedRowKeys: selected,
    onChange: setSelected,
  };

  const rowsToRun = force ? selectedRows : selectedRows.filter((r) => canApplyIn(r, action as RxActionCode));
  const blocked = selectedRows.filter((r) => !canApplyIn(r, action as RxActionCode));

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
        <span style={{ color: 'var(--op-text-secondary)', fontSize: 'var(--op-font-base)' }}>
          已选 {selectedRows.length} 件 · 待收发 {pendingCount} 件 · 在库 {inStockCount} 件
        </span>
        <Space wrap>
          <Button size="large" disabled={busy} onClick={() => openAction('OUTSOURCE_CACHE_IN')}>
            入待委外缓存
          </Button>
          <Button size="large" disabled={busy} onClick={() => openAction('STAGING_IN')}>
            入零件暂存
          </Button>
          <Button size="large" disabled={busy} onClick={() => openAction('SCRAP_IN')}>
            报废入库
          </Button>
        </Space>
      </div>
      <Table<PartRxDTO>
        rowKey={(r) => keyOf(r)}
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={parts}
        rowSelection={rowSelection}
        pagination={false}
        scroll={{ x: true }}
        locale={{ emptyText: <Empty description="该工卡没有零件" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
      />
      <Modal
        title={action ? ACTION_LABELS[action] : ''}
        open={!!action}
        onCancel={() => setAction(null)}
        okText="确认登记"
        confirmLoading={busy}
        destroyOnHidden
        width={620}
        onOk={async () => {
          if (!action) return;
          if (rowsToRun.length === 0) {
            message.warning('所选零件与该动作不匹配或已在库；如确需执行，请打开“强制”并填写原因');
            return;
          }
          const failures = await onBatch(rowsToRun, action, { note, force });
          if (failures.length === 0) setSelected([]);
          setAction(null);
        }}
      >
        <Paragraph type="secondary">
          每件生成一条出入库流水，记录工卡、零件、条码、处置与经办人；处置类型不匹配的零件会被拦截。
        </Paragraph>
        <div style={{ maxHeight: 200, overflow: 'auto', marginBottom: 12 }}>
          {selectedRows.map((row) => {
            const ok = action ? canApplyIn(row, action) : false;
            return (
              <div key={keyOf(row)} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                <Tag color={ok ? 'success' : 'default'}>{ok ? '可执行' : '需强制'}</Tag>
                <span>
                  {row.part_name}（{row.part_code}）×{row.quantity}
                </span>
                <Text type="secondary">
                  {row.in_stock
                    ? `已在${stockLabel(row.stock_type)}`
                    : `处置：${BIZ_LABELS[row.business_type]}`}
                </Text>
              </div>
            );
          })}
          {blocked.length > 0 ? (
            <Text type="warning">有 {blocked.length} 件与该动作不匹配，默认跳过；如需全部执行请打开“强制”。</Text>
          ) : null}
        </div>
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Space>
            <Switch checked={force} onChange={setForce} disabled={busy} />
            <Text>强制（忽略处置类型/状态限制，必须填写原因）</Text>
          </Space>
          <TextArea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="备注 / 强制原因（可选；强制时必填）"
            disabled={busy}
          />
        </Space>
      </Modal>
    </>
  );
}

/* ========== Tab 2 线边库 ========== */

function StockTab({
  overview,
  busy,
  loading,
  txScope,
  onTxScopeChange,
  transactions,
  onOne,
}: {
  overview: ReceiveOverview | null;
  busy: boolean;
  loading: boolean;
  txScope: 'card' | 'all';
  onTxScopeChange: (v: 'card' | 'all') => void;
  transactions: InventoryTxDTO[] | null;
  onOne: (body: {
    partId?: string;
    partCode?: string;
    partName?: string;
    action: RxActionCode;
    quantity?: number;
    stockType?: string;
    targetStockType?: string;
    note?: string;
    force?: boolean;
  }) => Promise<void>;
}) {
  const { message } = App.useApp();
  const [keyword, setKeyword] = useState('');
  const [outState, setOutState] = useState<{
    mode: 'part' | 'legacy';
    action: RxActionCode;
    stockType: string;
    part?: PartRxDTO;
    item?: StockItemDTO;
    max: number;
    label: string;
  } | null>(null);
  const [transferState, setTransferState] = useState<{ part: PartRxDTO; from: string; max: number } | null>(null);
  const [issueState, setIssueState] = useState<{ mode: 'request' | 'approve' | 'reject'; part: PartRxDTO } | null>(null);
  const [issueNote, setIssueNote] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');
  const [targetType, setTargetType] = useState<string | undefined>();

  const parts = overview?.parts ?? [];
  const items = overview?.stock_items ?? [];
  const kw = keyword.trim().toLowerCase();
  const match = (text: (string | null | undefined)[]) =>
    !kw || text.some((t) => String(t ?? '').toLowerCase().includes(kw));

  const openOut = (part: PartRxDTO) => {
    const zone = part.stock_type ?? 'staging';
    // C6：串件出库必须先有「审批通过」记录，否则不给出库选项
    const options = (OUT_OPTIONS[zone] ?? []).filter(
      (o) => o.value !== 'LINE_ISSUE' || part.last_action === 'LINE_ISSUE_APPROVE',
    );
    const lot = items.find((i) => i.source_part_id === part.id);
    setQuantity(1);
    setNote('');
    setOutState({
      mode: 'part',
      action: options[0]?.value ?? 'LINE_ISSUE',
      stockType: zone,
      part,
      max: Math.min(part.quantity, lot?.quantity ?? part.quantity),
      label: '',
    });
  };

  const openLegacyOut = (item: StockItemDTO) => {
    setQuantity(1);
    setNote('');
    setOutState({
      mode: 'legacy',
      action: 'ADJUST_OUT',
      stockType: item.stock_type,
      item,
      max: item.quantity,
      label: '',
    });
  };

  const columns: ColumnsType<InventoryTxDTO> = [
    { title: '时间', dataIndex: 'time', width: 110, render: (v: string) => fmtTime(v) },
    { title: '动作', dataIndex: 'label', width: 120 },
    { title: '零件', dataIndex: 'part_code', width: 150, ellipsis: true },
    { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
    {
      title: '库区',
      key: 'stock',
      width: 150,
      render: (_, row) => (
        <Space size={4} wrap>
          {row.stock_type ? <Tag>{stockLabel(row.stock_type)}</Tag> : <Tag>—</Tag>}
          {row.target_stock_type ? <Tag color="blue">→ {stockLabel(row.target_stock_type)}</Tag> : null}
        </Space>
      ),
    },
    {
      title: '单据',
      key: 'doc',
      width: 170,
      render: (_, row) =>
        row.source_doc_no ? (
          <Text ellipsis={{ tooltip: row.source_doc_no }} style={{ maxWidth: 160 }}>
            {row.source_doc_type} {row.source_doc_no}
          </Text>
        ) : (
          row.source_doc_type ?? '—'
        ),
    },
    { title: '经办人', dataIndex: 'operator', width: 100 },
    { title: '备注', dataIndex: 'note', ellipsis: true },
  ];

  const renderZone = (stockType: string) => {
    const stock = overview?.stocks.find((s) => s.stock_type === stockType);
    if (!stock) return null;
    const zoneParts = parts
      .filter((p) => p.in_stock && p.stock_type === stockType)
      .filter((p) => match([p.part_code, p.part_name, p.barcode]));
    const zoneItems = items
      .filter((i) => i.stock_type === stockType && i.quantity > 0)
      .filter((i) => match([i.part_code, i.part_name, i.barcode, i.source_card_id]));
    const totalQty = zoneItems.reduce((n, i) => n + i.quantity, 0);
    const options = OUT_OPTIONS[stockType] ?? [];

    return (
      <Card
        key={stockType}
        size="small"
        style={{ marginBottom: 16, background: 'var(--op-bg-elevated)' }}
        title={
          <Space wrap>
            <span>{stock.stock_name}</span>
            <Tag>{stock.stock_code}</Tag>
            {stock.location ? <Text type="secondary">位置 {stock.location}</Text> : null}
            <Text type="secondary" style={{ fontWeight: 400 }}>
              共 {totalQty} 件 / {zoneItems.length} 批次
            </Text>
          </Space>
        }
      >
        <Table<PartRxDTO>
          rowKey={(r) => keyOf(r)}
          size="small"
          pagination={false}
          dataSource={zoneParts}
          locale={{ emptyText: <Empty description="本卡无零件在该库" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            { title: '零件编号', dataIndex: 'part_code', ellipsis: true },
            { title: '名称', dataIndex: 'part_name', ellipsis: true },
            { title: '条码', dataIndex: 'barcode', ellipsis: true, render: (v?: string) => v || '—' },
            { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
            {
              title: '操作',
              key: 'op',
              width: 160,
              render: (_, row) => (
                <Space>
                  <Button size="small" disabled={busy || options.length === 0} onClick={() => openOut(row)}>
                    出库
                  </Button>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => {
                      setQuantity(1);
                      setNote('');
                      setTargetType(undefined);
                      setTransferState({
                        part: row,
                        from: stockType,
                        max: Math.min(
                          row.quantity,
                          items.find((i) => i.source_part_id === row.id)?.quantity ?? row.quantity,
                        ),
                      });
                    }}
                  >
                    移库
                  </Button>
                </Space>
              ),
            },
          ]}
        />
        <div style={{ marginTop: 8 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            库内全部批次（含其它工卡/历史库存）
          </Text>
          <Table<StockItemDTO>
            rowKey={(r) => r.id ?? `${r.stock_id}-${r.part_code}-${r.barcode ?? ''}`}
            size="small"
            pagination={false}
            style={{ marginTop: 4 }}
            dataSource={zoneItems}
            locale={{ emptyText: <Empty description="该库暂无结存" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
            columns={[
              { title: '零件编号', dataIndex: 'part_code', ellipsis: true },
              { title: '名称', dataIndex: 'part_name', ellipsis: true },
              {
                title: '批次/条码',
                dataIndex: 'barcode',
                ellipsis: true,
                render: (v?: string) => v || <Tag color="default">未分件</Tag>,
              },
              {
                title: '来源工卡',
                dataIndex: 'source_card_id',
                width: 110,
                render: (v?: string | null) => (v ? <Text copyable={{ text: v }}>{v.slice(0, 8)}…</Text> : '—'),
              },
              { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
              { title: '货位', dataIndex: 'bin_code', width: 90, render: (v?: string | null) => v || '—' },
              {
                title: '操作',
                key: 'op',
                width: 110,
                render: (_, row) =>
                  row.source_part_id ? null : (
                    <Button size="small" danger disabled={busy} onClick={() => openLegacyOut(row)}>
                      修正出库
                    </Button>
                  ),
              },
            ]}
          />
          <Space style={{ marginTop: 8 }}>
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                setQuantity(1);
                setNote('');
                setOutState({
                  mode: 'legacy',
                  action: 'ADJUST_IN',
                  stockType,
                  max: 999,
                  label: '',
                });
                setTargetType(undefined);
              }}
            >
              盘盈/修正入库
            </Button>
            <Text type="secondary" style={{ fontSize: 12 }}>
              修正类动作必须填写原因，用于盘点和账实调整
            </Text>
          </Space>
        </div>
      </Card>
    );
  };

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search
          allowClear
          size="large"
          style={{ width: 320 }}
          placeholder="扫码/输入零件编号、名称或条码定位"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <Select
          size="large"
          value={txScope}
          onChange={onTxScopeChange}
          style={{ width: 180 }}
          options={[
            { value: 'card', label: '本卡流水' },
            { value: 'all', label: '全部最近流水' },
          ]}
        />
        <Text type="secondary">共 {parts.length} 个零件，{items.filter((i) => i.quantity > 0).length} 个库存批次</Text>
      </Space>

      {STOCK_TYPE_ORDER.map(renderZone)}

      {/* C6：串件申请/审批（不允许先出后补账） */}
      <Card
        size="small"
        title="串件审批（本卡零件）"
        style={{ marginBottom: 16, background: 'var(--op-bg-elevated)' }}
        extra={
          <Text type="secondary" style={{ fontSize: 12 }}>
            串件出库需先申请并由有审批权限的人通过；发起与审批是两个 EADAF 权限（line_issue:request / line_issue:approve）
          </Text>
        }
      >
        <Table<PartRxDTO>
          rowKey={(r) => keyOf(r)}
          size="small"
          pagination={false}
          dataSource={parts.filter((p) => p.stock_type === 'staging')}
          locale={{ emptyText: <Empty description="本卡暂存库没有零件" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            { title: '零件编号', dataIndex: 'part_code', ellipsis: true },
            { title: '名称', dataIndex: 'part_name', ellipsis: true },
            { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
            {
              title: '串件状态',
              key: 'issue',
              width: 140,
              render: (_, row) => {
                if (row.last_action === 'LINE_ISSUE_REQUEST') return <Tag color="gold">待审批</Tag>;
                if (row.last_action === 'LINE_ISSUE_APPROVE') return <Tag color="success">已批准</Tag>;
                if (row.last_action === 'LINE_ISSUE_REJECT') return <Tag color="error">已驳回</Tag>;
                return <Tag>未申请</Tag>;
              },
            },
            {
              title: '操作',
              key: 'op',
              width: 260,
              render: (_, row) => {
                if (row.last_action === 'LINE_ISSUE_REQUEST') {
                  if (!overview?.permissions?.line_issue_approve) {
                    return <Text type="secondary">等待有审批权限的人处理</Text>;
                  }
                  return (
                    <Space>
                      <Button size="small" type="primary" disabled={busy} onClick={() => { setIssueNote(''); setIssueState({ mode: 'approve', part: row }); }}>
                        审批通过
                      </Button>
                      <Button size="small" danger disabled={busy} onClick={() => { setIssueNote(''); setIssueState({ mode: 'reject', part: row }); }}>
                        驳回
                      </Button>
                    </Space>
                  );
                }
                if (row.last_action === 'LINE_ISSUE_APPROVE') {
                  return (
                    <Button
                      size="small"
                      type="primary"
                      disabled={busy}
                      onClick={() => {
                        onOne({ partId: row.id, action: 'LINE_ISSUE', note: '串件出库（已审批）' }).catch((e: Error) =>
                          message.error(e.message),
                        );
                      }}
                    >
                      串件出库
                    </Button>
                  );
                }
                if (!overview?.permissions?.line_issue_request) {
                  return <Text type="secondary">无申请权限</Text>;
                }
                return (
                  <Button size="small" disabled={busy} onClick={() => { setIssueNote(''); setIssueState({ mode: 'request', part: row }); }}>
                    发起串件申请
                  </Button>
                );
              },
            },
          ]}
        />
      </Card>

      <Card size="small" title="出入库流水（服务端）" style={{ background: 'var(--op-bg-elevated)' }}>
        <Table<InventoryTxDTO>
          rowKey={(r) => r.id ?? r.transaction_no}
          size="small"
          loading={loading && !transactions}
          pagination={{ pageSize: 8 }}
          dataSource={transactions ?? []}
          locale={{ emptyText: <Empty description="暂无流水" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={columns}
        />
      </Card>

      {/* 出库 / 修正 */}
      <Modal
        title={
          outState?.mode === 'legacy'
            ? outState.action === 'ADJUST_IN'
              ? `盘盈/修正入库 · ${stockLabel(outState.stockType)}`
              : `修正出库 · ${stockLabel(outState.stockType)}`
            : outState
              ? `出库 · ${outState.part?.part_name ?? ''}`
              : '出库'
        }
        open={!!outState}
        onCancel={() => setOutState(null)}
        okText="确认"
        confirmLoading={busy}
        destroyOnHidden
        onOk={async () => {
          if (!outState) return;
          if (quantity <= 0) {
            message.warning('数量必须大于 0');
            return;
          }
          try {
            if (outState.mode === 'part' && outState.part) {
              await onOne({
                partId: outState.part.id,
                action: outState.action,
                quantity,
                note,
              });
              setOutState(null);
              return;
            }
            if (!note.trim()) {
              message.warning('修正类动作必须填写原因');
              return;
            }
            await onOne({
              partCode: outState.item?.part_code,
              partName: outState.item?.part_name ?? undefined,
              action: outState.action,
              quantity,
              stockType: outState.stockType,
              note,
            });
            setOutState(null);
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        {outState?.mode === 'part' && outState.part ? (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <Paragraph type="secondary" style={{ marginBottom: 0 }}>
              {outState.part.part_name}（{outState.part.part_code}）当前在「{stockLabel(outState.stockType)}」，可用 {outState.max}。
            </Paragraph>
            <Space>
              <Text>动作</Text>
              <Select
                value={outState.action}
                style={{ minWidth: 220 }}
                onChange={(v: RxActionCode) => setOutState({ ...outState, action: v })}
                options={OUT_OPTIONS[outState.stockType] ?? []}
              />
            </Space>
            <Space>
              <Text>数量</Text>
              <InputNumber min={1} max={outState.max} value={quantity} onChange={(v) => setQuantity(Number(v ?? 1))} />
            </Space>
            <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（可选）" />
          </Space>
        ) : (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <Space>
              <Text>零件编码</Text>
              <Input
                value={outState?.item?.part_code ?? ''}
                disabled={outState?.mode === 'legacy' && !!outState.item}
                onChange={(e) =>
                  setOutState((prev) => (prev ? { ...prev, item: { ...(prev.item ?? { stock_id: '', stock_type: prev.stockType, part_code: '', quantity: 0 }), part_code: e.target.value } } : prev))
                }
                placeholder="扫码或输入零件编码"
              />
              <Text>数量</Text>
              <InputNumber min={1} value={quantity} onChange={(v) => setQuantity(Number(v ?? 1))} />
            </Space>
            <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="修正原因（必填）" />
          </Space>
        )}
      </Modal>

      {/* 移库 */}
      <Modal
        title={transferState ? `移库 · ${transferState.part.part_name}` : '移库'}
        open={!!transferState}
        onCancel={() => setTransferState(null)}
        okText="确认移库"
        confirmLoading={busy}
        destroyOnHidden
        onOk={async () => {
          if (!transferState) return;
          if (!targetType) {
            message.warning('请选择目标库');
            return;
          }
          try {
            await onOne({
              partId: transferState.part.id,
              action: 'TRANSFER',
              quantity,
              targetStockType: targetType,
              note,
            });
            setTransferState(null);
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            从「{stockLabel(transferState?.from)}」移出，可用 {transferState?.max ?? 0}。
          </Paragraph>
          <Space>
            <Text>目标库</Text>
            <Select
              style={{ minWidth: 200 }}
              value={targetType}
              onChange={setTargetType}
              options={STOCK_TYPE_ORDER.filter((t) => t !== transferState?.from).map((t) => ({
                value: t,
                label: STOCK_TYPE_LABELS[t],
              }))}
            />
          </Space>
          <Space>
            <Text>数量</Text>
            <InputNumber min={1} max={transferState?.max ?? 1} value={quantity} onChange={(v) => setQuantity(Number(v ?? 1))} />
          </Space>
          <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（可选）" />
        </Space>
      </Modal>

      {/* C6：串件申请/审批 */}
      <Modal
        title={
          issueState?.mode === 'request'
            ? `发起串件申请 · ${issueState.part.part_name ?? ''}`
            : issueState?.mode === 'approve'
              ? `串件审批通过 · ${issueState.part.part_name ?? ''}`
              : `串件审批驳回 · ${issueState?.part.part_name ?? ''}`
        }
        open={!!issueState}
        onCancel={() => setIssueState(null)}
        okText={issueState?.mode === 'approve' ? '确认通过' : issueState?.mode === 'reject' ? '确认驳回' : '提交申请'}
        confirmLoading={busy}
        destroyOnHidden
        onOk={async () => {
          if (!issueState) return;
          if (issueState.mode === 'reject' && !issueNote.trim()) {
            message.warning('驳回必须填写原因');
            return;
          }
          const action: RxActionCode =
            issueState.mode === 'request'
              ? 'LINE_ISSUE_REQUEST'
              : issueState.mode === 'approve'
                ? 'LINE_ISSUE_APPROVE'
                : 'LINE_ISSUE_REJECT';
          try {
            await onOne({
              partId: issueState.part.id,
              action,
              note: issueNote.trim() || undefined,
            });
            setIssueState(null);
            setIssueNote('');
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {issueState?.mode === 'request'
              ? '申请只登记「谁、何时、哪件、为什么」；不会出库，也不允许先出后补账。'
              : issueState?.mode === 'approve'
                ? '通过后才允许做串件出库；审批人记入流水。'
                : '驳回后零件仍在库，可重新申请。'}
          </Paragraph>
          <TextArea
            rows={3}
            value={issueNote}
            onChange={(e) => setIssueNote(e.target.value)}
            placeholder={issueState?.mode === 'reject' ? '驳回原因（必填）' : '原因 / 备注'}
          />
        </Space>
      </Modal>
    </>
  );
}

/* ========== Tab 3 委外收发 ========== */

type OutsourcePhase = 'not_cached' | 'pending_ship' | 'shipped' | 'returned';

function outsourcePhase(part: PartRxDTO): OutsourcePhase {
  if (part.last_action === 'OUTSOURCE_RETURN') return 'returned';
  if (part.last_action === 'OUTSOURCE_SHIP') return 'shipped';
  if (part.in_stock && part.stock_type === 'outsource_cache') return 'pending_ship';
  return 'not_cached';
}

function OutsourceTab({
  parts,
  overview,
  busy,
  onBatch,
}: {
  parts: PartRxDTO[];
  overview: ReceiveOverview | null;
  busy: boolean;
  onBatch: (rows: PartRxDTO[], action: RxActionCode, opts?: BatchOptions) => Promise<string[]>;
}) {
  const { message } = App.useApp();
  const [selected, setSelected] = useState<Key[]>([]);
  const [action, setAction] = useState<RxActionCode | null>(null);
  const [note, setNote] = useState('');
  const [force, setForce] = useState(false);

  const osParts = parts.filter((p) => p.business_type === 'outsource' || (p.last_action ?? '').startsWith('OUTSOURCE'));
  const selectedRows = osParts.filter((p) => selected.includes(keyOf(p)));

  const groups: Array<{ phase: OutsourcePhase; title: string; action?: RxActionCode; hint: string }> = [
    { phase: 'not_cached', title: '未入待委外缓存', action: 'OUTSOURCE_CACHE_IN', hint: '先把件记入待委外缓存' },
    { phase: 'pending_ship', title: '待发运', action: 'OUTSOURCE_SHIP', hint: '登记出库发运（委外单→委外中）' },
    { phase: 'shipped', title: '已发运（待返回）', action: 'OUTSOURCE_RETURN', hint: '返回验收后入零件暂存待复检（委外单→已返回）' },
    { phase: 'returned', title: '已返回（待复检接收）', action: 'OUTSOURCE_ACCEPT', hint: '复检合格后接收（委外单→已接受）' },
  ];

  const open = (next: RxActionCode) => {
    const phase: OutsourcePhase =
      next === 'OUTSOURCE_CACHE_IN'
        ? 'not_cached'
        : next === 'OUTSOURCE_SHIP'
          ? 'pending_ship'
          : next === 'OUTSOURCE_RETURN'
            ? 'shipped'
            : 'returned';
    const rows = selectedRows.filter((r) => outsourcePhase(r) === phase);
    if (rows.length === 0) {
      message.warning('请勾选与动作阶段匹配的零件');
      return;
    }
    setNote('');
    setForce(false);
    setAction(next);
  };

  const orders = overview?.outsource_orders ?? [];
  const partsWithoutOrder = osParts.filter((p) => !orders.some((o) => o.part_code === p.part_code));

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button type="primary" size="large" disabled={busy} onClick={() => open('OUTSOURCE_CACHE_IN')}>
          入待委外缓存
        </Button>
        <Button size="large" disabled={busy} onClick={() => open('OUTSOURCE_SHIP')}>
          出库发运
        </Button>
        <Button size="large" disabled={busy} onClick={() => open('OUTSOURCE_RETURN')}>
          返回验收
        </Button>
        <Button size="large" disabled={busy} onClick={() => open('OUTSOURCE_ACCEPT')}>
          复检合格接收
        </Button>
        <Text type="secondary">已选 {selectedRows.length} 件</Text>
      </Space>

      {partsWithoutOrder.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`有 ${partsWithoutOrder.length} 个委外零件没有对应委外单`}
          description={partsWithoutOrder.map((p) => p.part_code).join('、')}
        />
      ) : null}

      {groups.map(({ phase, title, hint }) => {
        const rows = osParts.filter((p) => outsourcePhase(p) === phase);
        return (
          <Card
            key={phase}
            size="small"
            title={`${title}（${rows.length}）`}
            extra={<Text type="secondary" style={{ fontSize: 12 }}>{hint}</Text>}
            style={{ marginBottom: 12, background: 'var(--op-bg-elevated)' }}
          >
            <Table<PartRxDTO>
              rowKey={(r) => keyOf(r)}
              size="small"
              pagination={false}
              dataSource={rows}
              locale={{ emptyText: <Empty description="无" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
              rowSelection={{
                selectedRowKeys: selected,
                onChange: setSelected,
                getCheckboxProps: () => ({ disabled: phase === 'returned' }),
              }}
              columns={[
                { title: '零件编号', dataIndex: 'part_code' },
                { title: '名称', dataIndex: 'part_name' },
                { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
                { title: '条码', dataIndex: 'barcode', ellipsis: true, render: (v?: string) => v || '—' },
                {
                  title: '最近动作',
                  key: 'last',
                  width: 170,
                  render: (_, row) => (
                    <Space size={4}>
                      <Tag>{row.last_label ?? '—'}</Tag>
                      <Text type="secondary" style={{ fontSize: 12 }}>{fmtTime(row.last_time)}</Text>
                    </Space>
                  ),
                },
              ]}
            />
          </Card>
        );
      })}

      <Card size="small" title={`委外单（${orders.length}）`} style={{ background: 'var(--op-bg-elevated)' }}>
        <Table
          rowKey={(r: { id?: string; order_no: string }) => r.id ?? r.order_no}
          size="small"
          pagination={false}
          dataSource={orders}
          locale={{ emptyText: <Empty description="该工卡没有委外单" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            { title: '委外单号', dataIndex: 'order_no' },
            { title: '零件', dataIndex: 'part_code' },
            { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
            {
              title: '状态',
              dataIndex: 'status',
              width: 110,
              render: (v?: string) => <Tag>{v ? OUTSOURCE_STATUS_LABELS[v] ?? v : '—'}</Tag>,
            },
            { title: '发出', dataIndex: 'send_date', width: 120, render: (v?: string) => fmtTime(v) },
            { title: '返回', dataIndex: 'receive_date', width: 110, render: (v?: string) => fmtTime(v) },
            { title: '接受', dataIndex: 'accepted_at', width: 110, render: (v?: string) => fmtTime(v) },
          ]}
        />
      </Card>

      <Modal
        title={action ? `${ACTION_LABELS[action]}确认` : ''}
        open={!!action}
        onCancel={() => setAction(null)}
        okText="确认"
        confirmLoading={busy}
        destroyOnHidden
        width={560}
        onOk={async () => {
          if (!action) return;
          const failures = await onBatch(selectedRows, action, { note, force });
          if (failures.length === 0) setSelected([]);
          setAction(null);
        }}
      >
        <Paragraph type="secondary">
          委外发运/返回会更新零件收发状态并写库存流水；委外单状态请以委外单表为准（本轮不改委外单）。
        </Paragraph>
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Text strong>已选：</Text>
          <div style={{ maxHeight: 160, overflow: 'auto' }}>
            {selectedRows.map((p) => (
              <div key={keyOf(p)}>
                {p.part_name}（{p.part_code}）×{p.quantity} · {p.last_label ?? '未登记'}
              </div>
            ))}
          </div>
          <Space>
            <Switch checked={force} onChange={setForce} />
            <Text>强制（忽略阶段/处置限制，需填写原因）</Text>
          </Space>
          <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="交接备注 / 强制原因" />
        </Space>
      </Modal>
    </>
  );
}

/* ========== Tab 4 立库交接 ========== */

function WarehouseTab({
  parts,
  overview,
  busy,
  onHandover,
}: {
  parts: PartRxDTO[];
  overview: ReceiveOverview | null;
  busy: boolean;
  onHandover: (partIds: string[], note?: string, force?: boolean) => Promise<void>;
}) {
  const { message } = App.useApp();
  const [selected, setSelected] = useState<Key[]>([]);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  const [largeStep, setLargeStep] = useState(0);

  const candidates = parts.filter(
    (p) =>
      (p.business_type === 'warehouse' || p.business_type === 'outsource') &&
      p.logistics_status !== 'TO_WAREHOUSE' &&
      p.logistics_status !== 'ISSUED',
  );
  const smallParts = candidates.filter((p) => !p.is_large);
  const largeParts = candidates.filter((p) => p.is_large);
  const selectedParts = smallParts.filter((p) => selected.includes(keyOf(p)));
  const handovers = (overview?.transactions ?? []).filter((t) => t.source_doc_type === 'HANDOVER');

  const confirmHandover = async (rows: PartRxDTO[]) => {
    const ids = rows.map((r) => r.id).filter((id): id is string => !!id);
    if (ids.length === 0) {
      message.warning('请选择零件');
      return;
    }
    try {
      await onHandover(ids, note);
      setSelected([]);
      setNote('');
      setOpen(false);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <>
      <Card
        title="小件入立库缓存（OP04-1）"
        style={{ background: 'var(--op-bg-elevated)', marginBottom: 16 }}
        extra={<Text type="secondary" style={{ fontSize: 12 }}>核验后登记，系统同时生成 AGV 转运任务</Text>}
      >
        <Paragraph type="secondary">
          故检合格但尚未齐套的小零件，以及委外最终完成件，经收发工位核验后登记入立库；登记后库存从线边库出库，交接单号写入流水。
        </Paragraph>
        <Table<PartRxDTO>
          rowKey={(r) => keyOf(r)}
          size="small"
          pagination={false}
          dataSource={smallParts}
          locale={{ emptyText: <Empty description="没有待交接的小件" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          rowSelection={{
            selectedRowKeys: selected,
            onChange: setSelected,
            getCheckboxProps: (r) => ({ disabled: !r.id }),
          }}
          columns={[
            { title: '零件编号', dataIndex: 'part_code' },
            { title: '名称', dataIndex: 'part_name' },
            { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
            {
              title: '处置',
              dataIndex: 'business_type',
              width: 110,
              render: (t: BizType) => <Tag color={BIZ_COLORS[t]}>{BIZ_LABELS[t]}</Tag>,
            },
            {
              title: '收发状态',
              key: 'rx',
              width: 130,
              render: (_, row) => statusTag(row),
            },
          ]}
        />
        <Space style={{ marginTop: 12 }}>
          <Button type="primary" size="large" disabled={busy || selectedParts.length === 0} onClick={() => setOpen(true)}>
            登记入立库并发起转运
          </Button>
          <Text type="secondary">已选 {selectedParts.length} 件</Text>
        </Space>
      </Card>

      <Card title="大件收发（OP04-2 换载具）" style={{ background: 'var(--op-bg-elevated)', marginBottom: 16 }}>
        <Paragraph type="secondary">
          大零件形迹托盘空盘 AGV 至收发缓存区 → 复检合格大零件到站 → 更换载具 → AGV/人工入立库缓存。步骤仅用于现场提示，不产生库存流水；最终登记时才记账。
        </Paragraph>
        {largeParts.length === 0 ? (
          <Empty
            description="本卡没有标记为大件的零件（WorkCardPart.category=large）"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        ) : (
          <>
            <Steps
              current={largeStep}
              style={{ marginBottom: 16 }}
              items={[
                { title: '空盘到站' },
                { title: '合格件到站' },
                { title: '更换载具' },
                { title: '登记入立库' },
              ]}
            />
            <Space wrap style={{ marginBottom: 12 }}>
              <Button
                size="large"
                disabled={busy || largeStep >= 3}
                onClick={() => setLargeStep((n) => Math.min(3, n + 1))}
              >
                {largeStep >= 3 ? '已到最终步' : `确认：${['空盘到站', '合格件到站', '更换载具', '登记入立库'][largeStep]}`}
              </Button>
              <Button
                type="primary"
                size="large"
                disabled={busy || largeStep < 3}
                onClick={() => {
                  onHandover(
                    largeParts.map((p) => p.id).filter((id): id is string => !!id),
                    note || '大件换载具后入立库',
                  )
                    .then(() => setLargeStep(0))
                    .catch((e: Error) => message.error(e.message));
                }}
              >
                登记入立库（{largeParts.length} 件）
              </Button>
            </Space>
            <Table<PartRxDTO>
              rowKey={(r) => keyOf(r)}
              size="small"
              pagination={false}
              dataSource={largeParts}
              columns={[
                { title: '零件编号', dataIndex: 'part_code' },
                { title: '名称', dataIndex: 'part_name' },
                { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
                { title: '收发状态', key: 'rx', width: 130, render: (_, row) => statusTag(row) },
              ]}
            />
          </>
        )}
      </Card>

      <Card size="small" title={`立库交接记录（${handovers.length}）`} style={{ background: 'var(--op-bg-elevated)' }}>
        <Table<InventoryTxDTO>
          rowKey={(r) => r.id ?? r.transaction_no}
          size="small"
          pagination={false}
          dataSource={handovers}
          locale={{ emptyText: <Empty description="暂无交接记录" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            { title: '时间', dataIndex: 'time', width: 110, render: (v: string) => fmtTime(v) },
            { title: '零件', dataIndex: 'part_code' },
            { title: '数量', dataIndex: 'quantity', width: 70, align: 'center' },
            { title: '交接单/AGV', dataIndex: 'source_doc_no', width: 200, render: (v?: string | null) => v ?? '—' },
            { title: '经办人', dataIndex: 'operator', width: 100 },
            { title: '备注', dataIndex: 'note', ellipsis: true },
          ]}
        />
      </Card>

      <Modal
        title="立库交接确认"
        open={open}
        onCancel={() => setOpen(false)}
        okText="确认交接"
        confirmLoading={busy}
        destroyOnHidden
        width={560}
        onOk={() => confirmHandover(selectedParts)}
      >
        <Paragraph type="secondary">
          将为所选的 {selectedParts.length} 件生成一条 AGV 转运任务（OP04 → 立库交接区），并把任务号写入每一条出库流水。
        </Paragraph>
        <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="交接备注（可选）" />
      </Modal>
    </>
  );
}
