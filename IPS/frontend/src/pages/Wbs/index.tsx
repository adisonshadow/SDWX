/**
 * 单台计划（WBS）
 *
 * 左：令号选择；右：WBS 树表 + 批量顺延；TASK 节点点开侧栏看工卡/计划时段。
 */
import {
  CalendarOutlined,
  FieldTimeOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Form,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Splitter,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { Key } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import dayjs from 'dayjs';
import TitleWithHelp from '@/components/TitleWithHelp';
import {
  HALF_DAY_OPTIONS,
  WBS_NODE_TYPE_OPTIONS,
  WORK_CARD_STATUS_VALUE_ENUM,
} from '@/constants/enums';
import { usePatchSearchParams } from '@/hooks/useUrlQueryState';
import { crudList } from '@/services/crud';
import { getWorkHourMedian } from '@/services/monitor';
import {
  adjustWbsNodePlan,
  getWbsTree,
  postponeWbsNodes,
  switchWbsNodeHours,
} from '@/services/wbs';
import { listWorkstations } from '@/services/workstation';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  parseApiListResponse,
} from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import './index.scss';

const { Text, Title } = Typography;

interface OrderOption {
  id: string;
  workshopOrderNo: string;
  name?: string;
  repairMethod?: string;
  status?: string;
  planStartDate?: string | null;
  planEndDate?: string | null;
}

interface WbsTreeNode {
  id?: string;
  code: string;
  name?: string | null;
  level: number;
  nodeType: string;
  parentId?: string | null;
  sortOrder?: number;
  workshopOrderId: string;
  workstationId?: string | null;
  workCardTaskId?: string | null;
  operationInstanceId?: string | null;
  isRoutine?: boolean;
  status?: string;
  remark?: string | null;
  children?: WbsTreeNode[];
}

interface WorkCardRow {
  id?: string;
  workCardNo?: string;
  operationInstanceId?: string;
  status?: string;
  plannedDate?: string | null;
  plannedHalfDay?: string | null;
  standardHours?: string | number | null;
  selectedHours?: string | number | null;
  kitRequired?: boolean;
  workstationId?: string | null;
  wbsNodeId?: string | null;
  planSlots?: PlanSlotRow[];
}

interface PlanSlotRow {
  id?: string | null;
  date: string;
  halfDay: string;
  hours: number;
  seq: number;
  workstationId?: string | null;
}

function flattenTree(nodes: WbsTreeNode[]): WbsTreeNode[] {
  const out: WbsTreeNode[] = [];
  const walk = (list: WbsTreeNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children?.length) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

function statusTag(status?: string) {
  if (!status) return '-';
  const e = WORK_CARD_STATUS_VALUE_ENUM[status];
  if (!e) return <Tag>{status}</Tag>;
  const color =
    e.status === 'Success'
      ? 'green'
      : e.status === 'Error'
        ? 'red'
        : e.status === 'Warning'
          ? 'gold'
          : 'blue';
  return <Tag color={color}>{e.text}</Tag>;
}

function halfLabel(v?: string | null) {
  return HALF_DAY_OPTIONS.find((o) => o.value === v)?.label ?? '';
}

/** 与后端 lib/wbsRules.ts 对齐：未开工的工卡才可调整计划/切换工时/批量顺延 */
const WBS_EDITABLE_STATUSES = new Set([
  'PENDING_EFFECTIVE',
  'PENDING_ACCEPT',
  'PENDING_REPAIR',
  'KIT_SUSPENDED',
  'LOAD_SUSPENDED',
]);
const TERMINAL_ORDER_STATUSES = new Set(['COMPLETED', 'CANCELLED']);
const ORDER_STATUS_LABEL: Record<string, string> = {
  RELEASED: '已下达',
  IN_PROGRESS: '执行中',
  PAUSED: '暂停',
  COMPLETED: '已完工',
  CANCELLED: '已取消',
};
function orderStatusLabel(status?: string) {
  if (!status) return '';
  return ORDER_STATUS_LABEL[status] ?? status;
}
function orderStatusColor(status?: string) {
  if (status === 'COMPLETED') return 'green';
  if (status === 'CANCELLED') return 'red';
  if (status === 'IN_PROGRESS') return 'blue';
  if (status === 'RELEASED') return 'cyan';
  return 'default';
}
function cardReadonlyReason(card: WorkCardRow | null | undefined, orderStatus?: string): string | null {
  if (!card?.id) return null;
  if (orderStatus && TERMINAL_ORDER_STATUSES.has(orderStatus)) return `令号状态为「${orderStatusLabel(orderStatus)}」，只读`;
  const st = String(card.status ?? '').toUpperCase();
  if (st === 'REPAIR_DONE') return '工卡已修理结束，计划与工时只读';
  if (st === 'CANCELLED') return '工卡已取消，计划与工时只读';
  if (st === 'REPAIRING') return '工卡已开工（修理中），计划与工时只读';
  return null;
}
function isEditableCard(card: WorkCardRow | null | undefined, orderStatus?: string): boolean {
  if (!card?.id) return false;
  if (orderStatus && TERMINAL_ORDER_STATUSES.has(orderStatus)) return false;
  return WBS_EDITABLE_STATUSES.has(String(card.status ?? '').toUpperCase());
}
/** 汇总节点下是否存在 TASK 后代（空 PHASE/PACKAGE/GROUP 不展示状态，避免误显示「待接受」） */
function hasTaskDescendant(node: WbsTreeNode): boolean {
  return (node.children ?? []).some((c) => c.nodeType === 'TASK' || hasTaskDescendant(c));
}

export default function WbsPage() {
  const { searchParams, patchSearchParams } = usePatchSearchParams();
  const orderId = searchParams.get('orderId') || undefined;

  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [tree, setTree] = useState<WbsTreeNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeOrder, setTreeOrder] = useState<OrderOption | null>(null);
  const [canWrite, setCanWrite] = useState(true);
  const [writeDeniedReason, setWriteDeniedReason] = useState<string | null>(null);
  const [cards, setCards] = useState<WorkCardRow[]>([]);
  const [stationMap, setStationMap] = useState<Record<string, string>>({});
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<Key[]>([]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeNode, setActiveNode] = useState<WbsTreeNode | null>(null);
  const [activeCard, setActiveCard] = useState<WorkCardRow | null>(null);

  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [planForm] = Form.useForm();
  const [planSaving, setPlanSaving] = useState(false);

  const [hourModalOpen, setHourModalOpen] = useState(false);
  const [hourMode, setHourMode] = useState<'standard' | 'median'>('standard');
  const [medianHours, setMedianHours] = useState<number | null>(null);

  const cardByOp = useMemo(() => {
    const map = new Map<string, WorkCardRow>();
    for (const c of cards) {
      if (c.operationInstanceId) map.set(c.operationInstanceId, c);
    }
    return map;
  }, [cards]);
  const cardByWbsId = useMemo(() => {
    const map = new Map<string, WorkCardRow>();
    for (const c of cards) {
      if (c.wbsNodeId) map.set(c.wbsNodeId, c);
    }
    return map;
  }, [cards]);
  const cardForNode = useCallback(
    (node: WbsTreeNode | null | undefined): WorkCardRow | null => {
      if (!node) return null;
      // 与后端 wbsCardForNode 一致：wbsNodeId 优先，operationInstanceId 仅兜底
      const byWbs = node.id ? cardByWbsId.get(node.id) : undefined;
      if (byWbs) return byWbs;
      return node.operationInstanceId ? cardByOp.get(node.operationInstanceId) ?? null : null;
    },
    [cardByOp, cardByWbsId],
  );
  const treeReqRef = useRef(0);

  const loadOrders = useCallback(() => {
    setOrdersLoading(true);
    (async () => {
      // 分页拉全令号（crudList 默认每页 20；单台计划左侧列表不能只显示前 20 个）
      const raw: Array<Record<string, any>> = [];
      for (let page = 1; page <= 50; page += 1) {
        const res = await crudList('production', 'WorkshopOrder', { page, pageSize: 100 });
        const data = getApiData<{
          items?: Array<Record<string, any>>;
          total?: number;
          pagination?: { total?: number };
        }>(res);
        const items = data?.items ?? [];
        raw.push(...items);
        const total = data?.pagination?.total ?? data?.total ?? items.length;
        if (items.length < 100 || raw.length >= total) break;
      }
      const rank: Record<string, number> = { IN_PROGRESS: 0, RELEASED: 1, PAUSED: 2, COMPLETED: 3, CANCELLED: 4 };
      const list: OrderOption[] = raw
        .filter((i) => i.id)
        .map((i) => ({
          id: String(i.id),
          workshopOrderNo: String(i.workshopOrderNo ?? ''),
          name: i.name ?? undefined,
          repairMethod: i.repairMethod ?? undefined,
          status: i.status ?? undefined,
          planStartDate: i.planStartDate ?? null,
          planEndDate: i.planEndDate ?? null,
        }))
        .sort(
          (a, b) =>
            (rank[String(a.status ?? '')] ?? 9) - (rank[String(b.status ?? '')] ?? 9) ||
            String(b.workshopOrderNo).localeCompare(String(a.workshopOrderNo)),
        );
      setOrders(list);
      if (!orderId && list[0]?.id) {
        patchSearchParams({ orderId: list[0].id });
      }
    })()
      .catch((e) => message.error(getApiErrorMessage(e, '加载令号列表失败')))
      .finally(() => setOrdersLoading(false));
  }, [orderId, patchSearchParams]);

  const loadTree = useCallback(async (id: string) => {
    const req = ++treeReqRef.current;
    setTreeLoading(true);
    try {
      const treeRes = await getWbsTree(id);
      if (req !== treeReqRef.current) return;
      if (!isApiSuccess(treeRes)) {
        message.error(getApiErrorMessage(treeRes, '加载 WBS 失败'));
        setTree([]);
        setCards([]);
        setTreeOrder(null);
        setSelectedKeys([]);
        return;
      }
      const data = getApiData<{
        tree: WbsTreeNode[];
        total: number;
        order?: OrderOption | null;
        cards?: WorkCardRow[];
        canWrite?: boolean;
        writeDeniedReason?: string | null;
      }>(treeRes);
      const roots = data?.tree ?? [];
      setTree(roots);
      setTreeOrder(
        data?.order
          ? {
              id: data.order.id ?? id,
              workshopOrderNo: data.order.workshopOrderNo ?? '',
              name: data.order.name,
              repairMethod: data.order.repairMethod,
              status: data.order.status,
              planStartDate: data.order.planStartDate ?? null,
              planEndDate: data.order.planEndDate ?? null,
            }
          : null,
      );
      setExpandedKeys(flattenTree(roots).map((n) => n.id!).filter(Boolean));
      // 树接口一次返回全部工卡（含 planSlots），避免 listWorkCards 的 100 条截断
      setCards(data?.cards ?? []);
      setCanWrite(data?.canWrite !== false);
      setWriteDeniedReason(data?.writeDeniedReason ?? null);
      setSelectedKeys([]);
    } catch (e) {
      if (req === treeReqRef.current) {
        message.error(getApiErrorMessage(e, '加载 WBS 失败'));
        setTree([]);
        setCards([]);
        setTreeOrder(null);
        setSelectedKeys([]);
      }
    } finally {
      if (req === treeReqRef.current) setTreeLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOrders();
    listWorkstations().then((res) => {
      const { items } = parseApiListResponse<{
        id?: string;
        stationNo: string;
        name?: string;
      }>(res);
      const map: Record<string, string> = {};
      for (const s of items) {
        if (s.id) map[s.id] = `${s.stationNo}${s.name ? ` ${s.name}` : ''}`;
      }
      setStationMap(map);
    }).catch(() => undefined);
  }, [loadOrders]);

  useEffect(() => {
    if (orderId) void loadTree(orderId);
    else {
      setTree([]);
      setCards([]);
      setTreeOrder(null);
      setSelectedKeys([]);
    }
  }, [orderId, loadTree]);

  const selectOrder = (id: string) => {
    // 切令号立即清空上一令号的数据/选择/抽屉，避免旧节点被误操作
    treeReqRef.current += 1;
    setTree([]);
    setCards([]);
    setTreeOrder(null);
    setSelectedKeys([]);
    setDrawerOpen(false);
    setActiveNode(null);
    setActiveCard(null);
    setPlanModalOpen(false);
    setHourModalOpen(false);
    patchSearchParams({ orderId: id });
  };

  const openNode = (node: WbsTreeNode) => {
    setActiveNode(node);
    setActiveCard(cardForNode(node));
    setDrawerOpen(true);
  };

  // 树/工卡刷新后同步抽屉里的节点与工卡（避免调整/顺延后抽屉仍显示旧计划/旧状态）
  useEffect(() => {
    if (!drawerOpen || !activeNode?.id) return;
    const fresh = flattenTree(tree).find((n) => n.id === activeNode.id);
    if (!fresh) {
      setActiveNode(null);
      setActiveCard(null);
      return;
    }
    setActiveNode(fresh);
    setActiveCard(cardForNode(fresh));
    // 仅在树/工卡数据变化时同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, cards, drawerOpen]);

  const selectedOrder = orders.find((o) => o.id === orderId);
  const orderStatus = treeOrder?.status ?? selectedOrder?.status ?? '';
  const hasWbsWritePerm = canWrite;
  const activeEditable = isEditableCard(activeCard, orderStatus) && hasWbsWritePerm;
  const activeReadonlyReason =
    cardReadonlyReason(activeCard, orderStatus) ??
    (!hasWbsWritePerm
      ? writeDeniedReason ?? '当前账号无单台计划调整权限（需产品技术员/生产准备技术员角色）'
      : null);
  const activeHasSlots = (activeCard?.planSlots?.length ?? 0) > 0;
  const activePendingEffective = String(activeCard?.status ?? '').toUpperCase() === 'PENDING_EFFECTIVE';
  const activePlanEditable = activeEditable && !activePendingEffective;
  const canSwitchHours = activeEditable;
  const hoursDisabledReason = activeReadonlyReason ?? undefined;
  const todayYmd = dayjs().format('YYYY-MM-DD');
  const planMinDate =
    treeOrder?.planStartDate && treeOrder.planStartDate > todayYmd ? treeOrder.planStartDate : todayYmd;

  const doPostpone = () => {
    if (!canWrite) {
      message.warning(writeDeniedReason ?? '当前账号无单台计划调整权限（需产品技术员/生产准备技术员角色）');
      return;
    }
    const ids = selectedKeys.map(String);
    if (!ids.length) {
      message.warning('请先勾选未开工的任务节点');
      return;
    }
    let days = 1;
    modal.confirm({
      title: `批量顺延 ${ids.length} 个任务`,
      content: (
        <div style={{ marginTop: 12 }}>
          <Text type="secondary">
            按工作日（跳过周末/节假日）后移所选未开工任务（同步工卡、单台任务与计划时段）；若与后续工卡冲突或工位产能不足会被拒绝并提示。
          </Text>
          <InputNumber
            min={1}
            max={60}
            defaultValue={1}
            style={{ width: '100%', marginTop: 8 }}
            onChange={(v) => {
              days = Number(v) || 1;
            }}
          />
        </div>
      ),
      onOk: async () => {
        try {
          const res = await postponeWbsNodes(ids, days);
          const data = getApiData<{
            postponed?: number;
            shiftedTasks?: number;
            shiftedSlots?: number;
            skipped?: Array<{ nodeId: string; code?: string; reason: string }>;
            warnings?: string[];
          }>(res);
          const skipped = data?.skipped ?? [];
          const warnings = data?.warnings ?? [];
          let text = `已顺延 ${data?.postponed ?? ids.length} 个任务（工卡/任务/时段已同步）`;
          if (skipped.length) {
            text += `；跳过 ${skipped.length} 个：${skipped
              .map((s) => `${s.code ?? s.nodeId.slice(0, 8)}（${s.reason}）`)
              .join('、')}`;
          }
          message.success(text);
          if (warnings.length) message.warning(warnings.join('；'));
          if (orderId) await loadTree(orderId);
        } catch (e) {
          message.error(getApiErrorMessage(e, '顺延失败'));
        }
      },
    });
  };

  const openPlanEdit = () => {
    if (!activeCard?.id) {
      message.warning('该节点尚未关联工卡计划时段');
      return;
    }
    if (!activeEditable) {
      message.warning(activeReadonlyReason ?? '该工卡当前不可调整计划时段');
      return;
    }
    const initialDate =
      activeCard.plannedDate && activeCard.plannedDate >= planMinDate ? activeCard.plannedDate : planMinDate;
    planForm.setFieldsValue({
      plannedDate: dayjs(initialDate),
      plannedHalfDay: activeCard.plannedHalfDay || 'AM',
    });
    setPlanModalOpen(true);
  };

  const savePlan = async () => {
    const values = await planForm.validateFields();
    if (!activeCard?.id || !activeNode?.id) return;
    if (!activeEditable) {
      message.warning(activeReadonlyReason ?? '该工卡当前不可调整计划时段');
      return;
    }
    setPlanSaving(true);
    try {
      const res = await adjustWbsNodePlan(activeNode.id, {
        plannedDate: values.plannedDate.format('YYYY-MM-DD'),
        plannedHalfDay: values.plannedHalfDay,
      });
      const data = getApiData<{ warnings?: string[] }>(res);
      message.success('计划时段已更新（工卡/单台任务/计划时段已同步）');
      if (data?.warnings?.length) message.warning(data.warnings.join('；'));
      setPlanModalOpen(false);
      if (orderId) await loadTree(orderId);
    } catch (e) {
      message.error(getApiErrorMessage(e, '调整失败'));
    } finally {
      setPlanSaving(false);
    }
  };

  const openHourSwitch = async () => {
    if (!activeCard?.id) {
      message.warning('无关联工卡');
      return;
    }
    if (!activeEditable) {
      message.warning(activeReadonlyReason ?? '该工卡当前不可切换工时');
      return;
    }
    setHourMode('standard');
    setMedianHours(null);
    setHourModalOpen(true);
    try {
      const res = await getWorkHourMedian(activeCard.id);
      const data = getApiData<{ medianHours?: number | null }>(res);
      if (data?.medianHours != null) {
        setMedianHours(Number(data.medianHours));
      } else {
        setMedianHours(null);
        message.info('该工卡对应工序暂无历史中位数，可继续用标准工时');
      }
    } catch {
      // ignore
    }
  };

  const saveHourSwitch = async () => {
    if (!activeCard?.id || !activeNode?.id) return;
    if (!canSwitchHours) {
      message.warning(hoursDisabledReason ?? '该工卡当前不可切换工时');
      return;
    }
    const hours =
      hourMode === 'median'
        ? medianHours
        : Number(activeCard.standardHours ?? 0);
    if (hours == null || Number.isNaN(hours)) {
      message.warning('无可用工时值');
      return;
    }
    if (hours <= 0) {
      message.warning('工时必须大于 0');
      return;
    }
    try {
      await switchWbsNodeHours(activeNode.id, hours);
      message.success(`已切换为${hourMode === 'median' ? '历史中位数' : '标准工时'}：${hours}h`);
      setHourModalOpen(false);
      if (orderId) await loadTree(orderId);
    } catch (e) {
      message.error(getApiErrorMessage(e, '切换失败'));
    }
  };

  const columns = [
    {
      title: '编码',
      dataIndex: 'code',
      width: 220,
      render: (v: string, r: WbsTreeNode) =>
        r.nodeType === 'TASK' ? (
          <Tag
            color="blue"
            variant="outlined"
            style={{ cursor: 'pointer' }}
            onClick={() => openNode(r)}
          >
            {v}
          </Tag>
        ) : (
          <Tag
            color="default"
            variant="outlined"
            style={{ cursor: 'pointer' }}
          >
            {v}
          </Tag>
        ),
    },
    {
      title: '名称',
      dataIndex: 'name',
      width: 220,
      ellipsis: true,
      render: (v: string, r: WbsTreeNode) => (
        <a onClick={() => openNode(r)}>{v || r.code}</a>
      ),
    },
    {
      title: '类型',
      dataIndex: 'nodeType',
      width: 90,
      render: (v: string) =>
        WBS_NODE_TYPE_OPTIONS.find((o) => o.value === v)?.label ?? v,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v: string, r: WbsTreeNode) => {
        const card = cardForNode(r);
        if (card) return statusTag(card.status);
        if (r.nodeType !== 'TASK' && !hasTaskDescendant(r)) return <Text type="secondary">—</Text>;
        return statusTag(v);
      },
    },
    {
      title: (
        <TitleWithHelp title="计划时段" help="来自关联工卡的 plannedDate + 上/下午。" />
      ),
      key: 'plan',
      width: 150,
      render: (_: unknown, r: WbsTreeNode) => {
        const card = cardForNode(r);
        if (!card?.plannedDate) return <Text type="secondary">-</Text>;
        if (String(card.status ?? '').toUpperCase() === 'PENDING_EFFECTIVE') {
          return <Text type="secondary">未排产</Text>;
        }
        const slots = card.planSlots ?? [];
        const last = slots.length > 1 ? slots[slots.length - 1] : null;
        return (
          <Tooltip
            title={
              slots.length
                ? `计划时段：${slots
                    .map((s) => `${s.date} ${halfLabel(s.halfDay)} ${s.hours}h`)
                    .join(' / ')}`
                : '来自关联工卡 plannedDate + 上/下午'
            }
          >
            <Tag icon={<CalendarOutlined />}>
              {card.plannedDate} {halfLabel(card.plannedHalfDay)}
              {last ? ` ~ ${last.date} ${halfLabel(last.halfDay)}` : ''}
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: '工时',
      key: 'hours',
      width: 90,
      render: (_: unknown, r: WbsTreeNode) => {
        const card = cardForNode(r);
        if (!card) return '-';
        return card.selectedHours ?? card.standardHours ?? '-';
      },
    },
    {
      title: '工位',
      dataIndex: 'workstationId',
      width: 120,
      ellipsis: true,
      render: (v: string, r: WbsTreeNode) => {
        const card = cardForNode(r);
        const id = card?.workstationId ?? v;
        return id ? stationMap[id] ?? id : '-';
      },
    },
  ];

  const rowCanPostpone = (r: WbsTreeNode) => {
    if (!canWrite || r.nodeType !== 'TASK') return false;
    const card = cardForNode(r);
    return isEditableCard(card, orderStatus) && String(card?.status ?? '').toUpperCase() !== 'PENDING_EFFECTIVE';
  };

  return (
    <>
    <Splitter style={{ height: 'calc(100vh - 56px)' }}>
      <Splitter.Panel defaultSize={260} min={200} max="40%" collapsible>
        <div className="wbs-sider">
          <div className="wbs-sider__header">
            <Title level={5} style={{ margin: 0 }}>
              车间令号
            </Title>
            <Button
              type="text"
              size="small"
              icon={<ReloadOutlined />}
              loading={ordersLoading}
              onClick={loadOrders}
            />
          </div>
          <div className="wbs-sider__body">
            {orders.length === 0 && !ordersLoading ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无令号" />
            ) : (
              orders.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={`wbs-sider__item${o.id === orderId ? ' is-active' : ''}`}
                  onClick={() => selectOrder(o.id)}
                >
                  <span className="wbs-sider__no">{o.workshopOrderNo}</span>
                  <span className="wbs-sider__name">{o.name || o.repairMethod || ''}</span>
                  {o.status ? (
                    <Tag color={orderStatusColor(o.status)} style={{ marginInlineEnd: 0 }}>
                      {orderStatusLabel(o.status)}
                    </Tag>
                  ) : null}
                </button>
              ))
            )}
          </div>
        </div>
      </Splitter.Panel>

      <Splitter.Panel>
        <div className="wbs-main">
          {!orderId ? (
            <Empty description="请选择左侧令号" style={{ marginTop: 80 }} />
          ) : (
            <>
              <div className="wbs-main__toolbar">
                <Space wrap>
                  <Title level={4} style={{ margin: 0 }}>
                    {selectedOrder?.workshopOrderNo ?? treeOrder?.workshopOrderNo ?? '单台计划'}
                  </Title>
                  {orderStatus ? <Tag color={orderStatusColor(orderStatus)}>{orderStatusLabel(orderStatus)}</Tag> : null}
                  <Text type="secondary">WBS</Text>
                  {treeOrder?.planStartDate || treeOrder?.planEndDate ? (
                    <Text type="secondary">
                      计划 {treeOrder?.planStartDate ?? '—'} ~ {treeOrder?.planEndDate ?? '—'}
                    </Text>
                  ) : null}
                  <Link to={`/plan/orders/${orderId}`}>令号详情</Link>
                </Space>
                <Space>
                  <Tooltip title="仅未开工的任务可勾选顺延（已开工/已结束/已取消或令号已完工的不可顺延）">
                    <Button disabled={!selectedKeys.length} onClick={doPostpone}>
                      批量顺延{selectedKeys.length ? `（${selectedKeys.length}）` : ''}
                    </Button>
                  </Tooltip>
                  <Button
                    icon={<ReloadOutlined />}
                    loading={treeLoading}
                    onClick={() => orderId && void loadTree(orderId)}
                  >
                    刷新
                  </Button>
                </Space>
              </div>

              {!canWrite ? (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message="当前账号无单台计划调整权限：仅可查看 WBS 与计划时段"
                  description={
                    writeDeniedReason ??
                    '调整时段/工时切换/批量顺延需要「产品技术员」或「生产准备技术员」角色（ips:wbs:write）；请联系生产准备技术员或管理员在 EADAF 授予。'
                  }
                />
              ) : null}

              <Table
                size="small"
                rowKey="id"
                loading={treeLoading}
                columns={columns as any}
                dataSource={tree}
                pagination={false}
                expandable={{
                  expandedRowKeys: expandedKeys,
                  onExpandedRowsChange: (keys) => setExpandedKeys([...keys]),
                  childrenColumnName: 'children',
                }}
                rowSelection={{
                  selectedRowKeys: selectedKeys,
                  onChange: (keys) => setSelectedKeys(keys),
                  // 只允许勾选未开工的 TASK；不级联选择父节点/子节点（避免把已结束任务一起顺延）
                  checkStrictly: true,
                  getCheckboxProps: (r: any) => ({ disabled: !rowCanPostpone(r as WbsTreeNode) }),
                }}
                scroll={{ x: 960, y: 'calc(100vh - 160px)' }}
                locale={{
                  emptyText: (
                    <Empty description="该令号暂无 WBS 节点（投产后会生成 ROOT→PHASE→PACKAGE→GROUP→TASK 五层）" />
                  ),
                }}
              />
            </>
          )}
        </div>
      </Splitter.Panel>
    </Splitter>

      <Drawer
        title={`节点 · ${activeNode?.code ?? ''}`}
        width={480}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden
        extra={
          <Space>
            {activeCard?.id && activeEditable && (
              <>
                {activePlanEditable ? (
                  <Button size="small" icon={<CalendarOutlined />} onClick={openPlanEdit}>
                    调整时段
                  </Button>
                ) : null}
                <Tooltip title={canSwitchHours ? '切换标准/历史中位数工时；将同步重排该卡计划时段（仅未开工工卡）' : hoursDisabledReason}>
                  <Button
                    size="small"
                    icon={<FieldTimeOutlined />}
                    disabled={!canSwitchHours}
                    onClick={() => void openHourSwitch()}
                  >
                    工时切换
                  </Button>
                </Tooltip>
              </>
            )}
          </Space>
        }
      >
        {activeNode && (
          <Descriptions column={1} size="small" bordered style={{ marginBottom: 16 }}>
            <Descriptions.Item label="编码">{activeNode.code}</Descriptions.Item>
            <Descriptions.Item label="名称">{activeNode.name ?? '-'}</Descriptions.Item>
            <Descriptions.Item label="类型">
              {WBS_NODE_TYPE_OPTIONS.find((o) => o.value === activeNode.nodeType)?.label ??
                activeNode.nodeType}
            </Descriptions.Item>
            <Descriptions.Item label="层级">L{activeNode.level}</Descriptions.Item>
            <Descriptions.Item label="例行">
              {activeNode.isRoutine === false ? (
                <Tag color="orange">非例行</Tag>
              ) : (
                <Tag>例行</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="备注">{activeNode.remark ?? '-'}</Descriptions.Item>
          </Descriptions>
        )}

        {activeCard ? (
          <>
            {activeReadonlyReason ? (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message={`${activeReadonlyReason}；计划时段与工时不可调整`}
              />
            ) : activePendingEffective ? (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message="该工卡待生效（未排产）：可切换工时；请先排产/生效后再调整计划时段"
              />
            ) : activeEditable && activeHasSlots ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message="该工卡已排产生成计划时段：可调整时段（计划时段整体平移）或切换工时（按新工时重排本卡时段）；目标须为工作日，且同步校验前后序 DAG 与工位半日产能，冲突会被拒绝"
              />
            ) : null}
            <Title level={5}>关联工卡</Title>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="工卡号">
                <Link to={`/dispatch/workcards/${activeCard.id}`}>{activeCard.workCardNo}</Link>
              </Descriptions.Item>
              <Descriptions.Item label="状态">{statusTag(activeCard.status)}</Descriptions.Item>
              <Descriptions.Item label="计划时段">
                {activePendingEffective
                  ? '未排产（待生效）'
                  : activeCard.plannedDate
                  ? `${activeCard.plannedDate} ${halfLabel(activeCard.plannedHalfDay)}${
                      activeHasSlots
                        ? ` ~ ${activeCard.planSlots?.[activeCard.planSlots.length - 1]?.date ?? ''} ${halfLabel(
                            activeCard.planSlots?.[activeCard.planSlots.length - 1]?.halfDay,
                          )}`
                        : ''
                    }`
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="标准工时">{activeCard.standardHours ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="选用工时">{activeCard.selectedHours ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="齐套">
                {activeCard.kitRequired ? <Tag color="orange">需齐套</Tag> : <Tag>无需</Tag>}
              </Descriptions.Item>
              <Descriptions.Item label="工位">
                {activeCard.workstationId
                  ? stationMap[activeCard.workstationId] ?? activeCard.workstationId
                  : '-'}
              </Descriptions.Item>
              {activeNode?.remark ? (
                <Descriptions.Item label="操作记录">
                  <span style={{ whiteSpace: 'pre-wrap' }}>{activeNode.remark}</span>
                </Descriptions.Item>
              ) : null}
            </Descriptions>
            {activePendingEffective ? (
              <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
                尚未排产：当前可切换工时；排产/生效后生成计划时段，届时可调整时段（整体平移）或切换工时。
              </Text>
            ) : activeCard.planSlots?.length ? (
              <div style={{ marginTop: 10, marginBottom: 12 }}>
                <Text type="secondary">
                  计划时段明细（共 {activeCard.planSlots.length} 段 /{' '}
                  {activeCard.planSlots.reduce((sum, s) => sum + Number(s.hours ?? 0), 0)} h）：
                </Text>
                <div style={{ marginTop: 6 }}>
                  <Space size={[4, 4]} wrap>
                    {activeCard.planSlots.map((s) => (
                      <Tag key={s.id ?? `${s.date}-${s.halfDay}`}>
                        {s.date} {halfLabel(s.halfDay)} · {s.hours}h
                      </Tag>
                    ))}
                  </Space>
                </div>
              </div>
            ) : activeEditable ? (
              <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
                尚未生成计划时段（可能未配置工位）；可调整计划时段或切换工时。
              </Text>
            ) : null}
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              activeNode?.workCardTaskId || activeNode?.operationInstanceId
                ? '该节点已关联工卡任务/工序实例，但未找到对应工卡（检查工卡 wbsNodeId 是否回写）'
                : activeNode && ['ROOT', 'PHASE', 'PACKAGE', 'GROUP'].includes(activeNode.nodeType ?? '')
                  ? '汇总节点不直接关联工卡，请选择下级任务节点'
                  : '该任务节点尚未关联工序实例或工卡'
            }
          />
        )}
      </Drawer>

      <Modal
        title="调整计划时段"
        open={planModalOpen}
        onCancel={() => setPlanModalOpen(false)}
        onOk={() => void savePlan()}
        confirmLoading={planSaving}
        destroyOnHidden
      >
        <Form form={planForm} layout="vertical" style={{ marginTop: 8 }}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message="仅未开工的任务可调整；保存后同步工卡、单台计划任务与计划时段（整段平移）；目标须为工作日（周末/节假日不可选），早于前序结束、晚于后续开始或工位产能不足会被拒绝。"
          />
          <Form.Item
            name="plannedDate"
            label="计划日期"
            rules={[{ required: true, message: '请选择日期' }]}
          >
            <DatePicker
              style={{ width: '100%' }}
              disabledDate={(d) => !!d && d.format('YYYY-MM-DD') < planMinDate}
            />
          </Form.Item>
          <Form.Item
            name="plannedHalfDay"
            label="上/下午"
            rules={[{ required: true }]}
          >
            <Select options={HALF_DAY_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="工时选用切换"
        open={hourModalOpen}
        onCancel={() => setHourModalOpen(false)}
        onOk={() => void saveHourSwitch()}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="工时切换仅用于未开工工卡；切换后同步选用工时与 WBS 预计工时，并按新工时重排该卡已有计划时段（新增时段跳过周末/节假日，不重排其它工卡）；与后续工卡冲突或工位产能不足会被拒绝。"
        />
        <Radio.Group
          value={hourMode}
          onChange={(e) => setHourMode(e.target.value)}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <Radio value="standard">
            标准工时（{activeCard?.standardHours ?? '-'} h）
          </Radio>
          <Radio value="median" disabled={medianHours == null}>
            历史中位数（{medianHours != null ? `${medianHours} h` : '暂无样本'}）
          </Radio>
        </Radio.Group>
      </Modal>
    </>
  );
}
