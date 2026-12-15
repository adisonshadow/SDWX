/**
 * 齐套管理
 *
 * - 齐套工卡：需齐套工卡列表 + 校验 / 挂起 / 恢复
 * - 缺项追踪：未满足齐套需求
 * - 委外看板：在途委外 + 标记返回 / 重新接受
 */
import {
  CheckCircleOutlined,
  EyeOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import type { ActionType } from '@ant-design/pro-components';
import { PageContainer } from '@ant-design/pro-components';
import {
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Empty,
  Progress,
  Space,
  Table,
  Tag,
  Tabs,
  Typography,
} from 'antd';
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { TagBadges } from '@/components/material/TagBadges';
import { useMaterialTags } from '@/hooks/useMaterialTags';
import { crudList } from '@/services/crud';
import {
  TABLE_ACTION_COLUMN_BASE,
  TableActions,
  TableActionButton,
} from '@/components/TableActions';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import {
  HALF_DAY_OPTIONS,
  KIT_DIMENSION_OPTIONS,
  OUTSOURCING_STATUS_OPTIONS,
  OUTSOURCING_STATUS_VALUE_ENUM,
  SCHEDULE_PRIORITY_VALUE_ENUM,
  WORK_CARD_STATUS_VALUE_ENUM,
} from '@/constants/enums';
import { usePatchSearchParams } from '@/hooks/useUrlQueryState';
import { useProTableSearchCollapse } from '@/hooks/useProTableSearchCollapse';
import {
  checkKit,
  confirmKit,
  getKitRequirements,
  listKitRequirements,
  listOutsourcing,
  updateOutsourcing,
  type KitCardSummary,
  type KitRequirementDetail,
  type KitRequirementOutsourcing,
  type KitRequirementRow,
} from '@/services/kit';
import {
  acceptWorkCard,
  listWorkCards,
  resumeWorkCard,
  suspendWorkCard,
} from '@/services/workcards';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  parseApiListResponse,
} from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { kitCardColumns } from './schema';

const { Text } = Typography;

const DIMENSION_COLOR: Record<string, string> = {
  MATERIAL: 'blue',
  PERSON: 'purple',
  EQUIPMENT: 'cyan',
};

const statusTagColor = (status?: string | null): string => {
  const e = status ? WORK_CARD_STATUS_VALUE_ENUM[status] : undefined;
  if (!e) return 'default';
  if (e.status === 'Success') return 'green';
  if (e.status === 'Error') return 'red';
  if (e.status === 'Warning') return 'gold';
  if (e.status === 'Processing') return 'blue';
  return 'default';
};

type KitExtra = {
  _kitTotal?: number;
  _kitSatisfied?: number;
  _kitMissing?: number;
  _kitPercent?: number;
};

export default function KitPage() {
  const navigate = useNavigate();
  const { searchParams, patchSearchParams } = usePatchSearchParams();
  const tab = searchParams.get('tab') || 'cards';

  const cardsRef = useRef<ActionType | undefined>(undefined);
  const missingRef = useRef<ActionType | undefined>(undefined);
  const outRef = useRef<ActionType | undefined>(undefined);
  const cardsSearch = useProTableSearchCollapse('dispatch.kit.cards');
  const missingSearch = useProTableSearchCollapse('dispatch.kit.missing');
  const outSearch = useProTableSearchCollapse('dispatch.kit.outsourcing');

  const [kitCache, setKitCache] = useState<Record<string, KitExtra>>({});
  const { tags: materialTags } = useMaterialTags();
  const tagByCode = useMemo(
    () => new Map(materialTags.map((tag) => [tag.tagCode, tag])),
    [materialTags],
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerCard, setDrawerCard] = useState<Record<string, any> | null>(null);
  const [drawerReqs, setDrawerReqs] = useState<Record<string, any>[]>([]);
  const [drawerKit, setDrawerKit] = useState<KitExtra | null>(null);
  const [drawerWorkCard, setDrawerWorkCard] = useState<KitCardSummary | null>(null);
  const [drawerOutsourcing, setDrawerOutsourcing] = useState<KitRequirementOutsourcing[]>([]);
  const [drawerOnlyMissing, setDrawerOnlyMissing] = useState(false);

  const mergeKit = (id: string, kit: KitExtra) => {
    setKitCache((prev) => ({ ...prev, [id]: kit }));
  };

  const runCheck = async (id: string, silent = false) => {
    const res = await checkKit(id);
    if (!isApiSuccess(res)) {
      if (!silent) message.error(getApiErrorMessage(res, '齐套校验失败'));
      return null;
    }
    const data = getApiData<{
      satisfied: boolean;
      total: number;
      satisfiedCount: number;
      missing: number;
    }>(res);
    if (!data) return null;
    const extra: KitExtra = {
      _kitTotal: data.total,
      _kitSatisfied: data.satisfiedCount,
      _kitMissing: data.missing,
      _kitPercent: data.total > 0 ? Math.round((data.satisfiedCount / data.total) * 100) : 100,
    };
    mergeKit(id, extra);
    if (!silent) {
      message.success(
        data.satisfied ? '齐套已满足' : `齐套未满足，缺 ${data.missing} 项`,
      );
      cardsRef.current?.reload();
    }
    return extra;
  };

  const openDetail = async (record: Record<string, any>, opts?: { keepFilter?: boolean }) => {
    if (!record.id) return;
    setDrawerCard(record);
    setDrawerOpen(true);
    setDrawerLoading(true);
    if (!opts?.keepFilter) setDrawerOnlyMissing(false);
    try {
      const [reqRes, kit] = await Promise.all([
        getKitRequirements(record.id),
        runCheck(record.id, true),
      ]);
      const data = isApiSuccess(reqRes) ? getApiData<KitRequirementDetail>(reqRes) : null;
      setDrawerReqs(data?.items ?? []);
      setDrawerWorkCard(data?.workCard ?? null);
      setDrawerOutsourcing(data?.outsourcing ?? []);
      setDrawerKit(kit);
    } catch (e) {
      setDrawerReqs([]);
      setDrawerWorkCard(null);
      setDrawerOutsourcing([]);
      message.error((e as Error)?.message || '齐套明细加载失败');
    } finally {
      setDrawerLoading(false);
    }
  };

  /** 确认齐套满足（缺省确认全部未满足项） */
  const doConfirmKit = async (requirementIds?: string[]) => {
    if (!drawerCard?.id) return;
    const res = await confirmKit(drawerCard.id, requirementIds);
    if (!isApiSuccess(res)) {
      message.error(getApiErrorMessage(res, '确认齐套失败'));
      return;
    }
    const data = getApiData<{ updated?: number; kit?: { satisfied?: boolean; missing?: number } }>(res);
    message.success(
      data?.updated
        ? `已确认 ${data.updated} 项齐套`
        : data?.kit?.satisfied
          ? '齐套已全部满足'
          : '无需确认',
    );
    await openDetail(drawerCard, { keepFilter: true });
    cardsRef.current?.reload();
    missingRef.current?.reload();
  };

  const doSuspend = (id: string) => {
    modal.confirm({
      title: '确认齐套挂起？',
      content: '挂起后释放管道占用，待齐套满足后可恢复。',
      onOk: async () => {
        const res = await suspendWorkCard(id);
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '挂起失败'));
          return;
        }
        message.success('已挂起');
        cardsRef.current?.reload();
      },
    });
  };

  const doResume = (id: string) => {
    modal.confirm({
      title: '确认恢复？',
      content: '将先校验齐套；未满足时无法恢复。',
      onOk: async () => {
        const res = await resumeWorkCard(id);
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '恢复失败'));
          return;
        }
        message.success('已恢复为待修理');
        cardsRef.current?.reload();
      },
    });
  };

  const markReturned = (id: string, workCardId?: string) => {
    modal.confirm({
      title: '确认委外件已返回？',
      onOk: async () => {
        const res = await updateOutsourcing(id, {
          status: 'RETURNED',
          returnedAt: new Date().toISOString(),
        });
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '更新失败'));
          return;
        }
        message.success('已标记返回');
        if (workCardId) await runCheck(workCardId, true);
        outRef.current?.reload();
      },
    });
  };

  const reAccept = (workCardId: string) => {
    modal.confirm({
      title: '重新接受工卡？',
      content: '委外返回后重新接受，并刷新齐套状态。',
      onOk: async () => {
        const kitRes = await checkKit(workCardId);
        if (!isApiSuccess(kitRes)) {
          message.error(getApiErrorMessage(kitRes, '齐套校验失败'));
          return;
        }
        const kit = getApiData<{ satisfied: boolean; missing: number }>(kitRes);
        if (kit && !kit.satisfied) {
          message.warning(`齐套仍缺 ${kit.missing} 项，暂不可接受`);
          return;
        }
        const res = await acceptWorkCard(workCardId);
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '接受失败'));
          return;
        }
        message.success('已重新接受');
        outRef.current?.reload();
      },
    });
  };

  const cardInfo = drawerWorkCard ?? (drawerCard
    ? {
        workCardNo: drawerCard.workCardNo,
        name: drawerCard.name,
        status: drawerCard.status,
        priority: drawerCard.priority,
        plannedDate: drawerCard.plannedDate,
        plannedHalfDay: drawerCard.plannedHalfDay,
        standardHours: drawerCard.standardHours,
        workshopOrderId: drawerCard.workshopOrderId,
        workshopOrderNo: drawerCard.workshopOrderNo,
        workstationName: drawerCard.workstationName,
        operationName: drawerCard.operationName,
      }
    : null);
  const halfDayLabel =
    HALF_DAY_OPTIONS.find((o) => o.value === cardInfo?.plannedHalfDay)?.label ??
    cardInfo?.plannedHalfDay ??
    '';
  const missingCount = drawerReqs.filter((r) => !r.satisfied).length;
  const sortedReqs = [...(drawerReqs as KitRequirementRow[])].sort((a, b) => {
    if (Boolean(a.satisfied) !== Boolean(b.satisfied)) return a.satisfied ? 1 : -1;
    return String(a.dimension ?? '').localeCompare(String(b.dimension ?? ''));
  });
  const shownReqs = drawerOnlyMissing ? sortedReqs.filter((r) => !r.satisfied) : sortedReqs;
  const outsourcingById = new Map(
    drawerOutsourcing
      .filter((o) => o.id)
      .map((o) => [String(o.id), o] as const),
  );

  const renderRequirementMaterial = (r: KitRequirementRow) => {
    const m = r.material;
    if (!m) {
      return (
        <div>
          <Text>{r.name || r.materialLabel || '—'}</Text>
          {r.materialId ? (
            <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)' }}>
              物料主数据未找到（{r.materialId}）
            </div>
          ) : null}
          {r.remark ? (
            <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)' }}>备注：{r.remark}</div>
          ) : null}
        </div>
      );
    }
    const meta = [
      m.spec ? `规格 ${m.spec}` : '',
      m.modelNo ? `型号 ${m.modelNo}` : '',
      m.unit ? `单位 ${m.unit}` : '',
      m.binCode ? `库位 ${m.binCode}` : '',
    ].filter(Boolean);
    const tagChips = String(m.tagCodes ?? '')
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean)
      .map((code) => tagByCode.get(code))
      .filter((tag): tag is NonNullable<typeof tag> => Boolean(tag))
      .map((tag) => ({
        tagCode: tag.tagCode,
        tagName: tag.tagName,
        tagGroup: tag.tagGroup,
        color: tag.color,
      }));
    return (
      <div>
        <Space size={6} wrap>
          <Text strong>{m.name || r.name || '未命名物料'}</Text>
          {m.materialNo ? (
            <Text code style={{ fontSize: 12 }}>
              {m.materialNo}
            </Text>
          ) : null}
        </Space>
        <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 2 }}>
          {meta.length ? meta.join(' · ') : '规格/型号/单位未维护'}
        </div>
        {tagChips.length ? (
          <div style={{ marginTop: 4 }}>
            <TagBadges tags={tagChips} max={5} />
          </div>
        ) : null}
        {r.remark ? (
          <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.45)', marginTop: 2 }}>
            备注：{r.remark}
          </div>
        ) : null}
      </div>
    );
  };

  const renderRequirementOutsourcing = (r: KitRequirementRow) => {
    const out = r.outsourcing ?? (r.outsourcingId ? outsourcingById.get(String(r.outsourcingId)) : undefined);
    if (!out) return <Text type="secondary">—</Text>;
    const e = out.status ? OUTSOURCING_STATUS_VALUE_ENUM[out.status] : undefined;
    return (
      <div>
        <div style={{ fontSize: 12 }}>
          {[out.orderNo, out.partName].filter(Boolean).join(' · ') || '委外记录'}
        </div>
        <div style={{ marginTop: 2 }}>
          <Tag color={e?.status === 'Success' ? 'green' : e?.status === 'Processing' ? 'blue' : e?.status === 'Warning' ? 'gold' : 'default'}>
            {e?.text ?? out.status ?? '—'}
          </Tag>
        </div>
      </div>
    );
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Tabs
        activeKey={tab}
        onChange={(key) => patchSearchParams({ tab: key === 'cards' ? null : key })}
        items={[
          {
            key: 'cards',
            label: '齐套工卡',
            children: (
              <UrlSyncedProTable<Record<string, any>>
                actionRef={cardsRef}
                rowKey="id"
                headerTitle="需齐套工卡"
                scroll={{ x: 'max-content' }}
                search={cardsSearch}
                urlFilterKeys={['status', 'workstationId']}
                options={DEFAULT_PRO_TABLE_OPTIONS}
                columns={[
                  ...kitCardColumns,
                  {
                    ...TABLE_ACTION_COLUMN_BASE,
                    width: 4 * 24 + 12 * 2,
                    render: (_, record) => (
                      <TableActions>
                        <TableActionButton
                          title="缺项明细"
                          icon={<EyeOutlined />}
                          onClick={() => openDetail(record)}
                        />
                        <TableActionButton
                          title="齐套校验"
                          icon={<CheckCircleOutlined />}
                          onClick={() => runCheck(record.id)}
                        />
                        {record.status !== 'KIT_SUSPENDED' &&
                          record.status !== 'REPAIR_DONE' &&
                          record.status !== 'CANCELLED' && (
                            <TableActionButton
                              title="齐套挂起"
                              icon={<PauseCircleOutlined />}
                              onClick={() => doSuspend(record.id)}
                            />
                          )}
                        {record.status === 'KIT_SUSPENDED' && (
                          <TableActionButton
                            title="恢复"
                            icon={<UndoOutlined />}
                            onClick={() => doResume(record.id)}
                          />
                        )}
                      </TableActions>
                    ),
                  },
                ]}
                request={async (params) => {
                  const [res, ordersRes] = await Promise.all([
                    listWorkCards({
                      status: params.status,
                      workstationId: params.workstationId,
                      kitRequired: true,
                      page: params.current,
                      pageSize: params.pageSize,
                    }),
                    crudList('production', 'WorkshopOrder', { pageSize: 500 }),
                  ]);
                  const { items: orders } = parseApiListResponse<{
                    id?: string;
                    workshopOrderNo: string;
                  }>(ordersRes);
                  const orderNoById = new Map(
                    orders.filter((o) => o.id).map((o) => [o.id!, o.workshopOrderNo]),
                  );
                  const parsed = parseApiListResponse<Record<string, any>>(res);
                  const items = parsed.items.map((i) => ({
                    ...i,
                    workshopOrderNo:
                      i.workshopOrderNo || orderNoById.get(String(i.workshopOrderId ?? '')) || null,
                    ...(i.id ? kitCache[i.id] : {}),
                  }));
                  return { ...parsed, data: items, items };
                }}
              />
            ),
          },
          {
            key: 'missing',
            label: '缺项追踪',
            children: (
              <UrlSyncedProTable<Record<string, any>>
                actionRef={missingRef}
                rowKey="id"
                headerTitle="未满足齐套需求"
                scroll={{ x: 'max-content' }}
                search={missingSearch}
                urlFilterKeys={['dimension', 'workCardId']}
                options={DEFAULT_PRO_TABLE_OPTIONS}
                columns={[
                  {
                    title: '工卡',
                    dataIndex: 'workCardId',
                    width: 110,
                    ellipsis: true,
                    render: (_, r) =>
                      r.workCardId ? (
                        <Link to={`/dispatch/workcards/${r.workCardId}`}>
                          {r.workCardNo || '查看工卡'}
                        </Link>
                      ) : (
                        '-'
                      ),
                  },
                  {
                    title: '维度',
                    dataIndex: 'dimension',
                    width: 110,
                    valueType: 'select',
                    fieldProps: { options: KIT_DIMENSION_OPTIONS, allowClear: true },
                    render: (_, r) =>
                      KIT_DIMENSION_OPTIONS.find((o) => o.value === r.dimension)?.label ??
                      r.dimension,
                  },
                  {
                    title: '物料 / 需求项',
                    dataIndex: 'materialId',
                    width: 220,
                    ellipsis: true,
                    hideInSearch: true,
                    render: (_, r) => r.name || '—',
                  },
                  {
                    title: '委外',
                    dataIndex: 'outsourcingId',
                    ellipsis: true,
                    hideInSearch: true,
                    render: (v) => v || '-',
                  },
                  {
                    title: '状态',
                    dataIndex: 'satisfied',
                    width: 90,
                    hideInSearch: true,
                    render: () => <Tag color="red">未满足</Tag>,
                  },
                  {
                    ...TABLE_ACTION_COLUMN_BASE,
                    width: 1 * 24 + 12 * 2,
                    render: (_, record) => (
                      <TableActions>
                        <TableActionButton
                          title="打开工卡"
                          icon={<EyeOutlined />}
                          onClick={() => navigate(`/dispatch/workcards/${record.workCardId}`)}
                        />
                      </TableActions>
                    ),
                  },
                ]}
                request={async (params) => {
                  const res = await listKitRequirements({
                    workCardId: params.workCardId,
                    dimension: params.dimension,
                    satisfied: false,
                    page: params.current,
                    pageSize: params.pageSize,
                  });
                  return parseApiListResponse(res);
                }}
              />
            ),
          },
          {
            key: 'outsourcing',
            label: '委外看板',
            children: (
              <UrlSyncedProTable<Record<string, any>>
                actionRef={outRef}
                rowKey="id"
                headerTitle="委外件齐套"
                scroll={{ x: 'max-content' }}
                search={outSearch}
                urlFilterKeys={['status', 'workCardId']}
                options={DEFAULT_PRO_TABLE_OPTIONS}
                columns={[
                  {
                    title: '工卡',
                    dataIndex: 'workCardId',
                    width: 110,
                    ellipsis: true,
                    render: (_, r) =>
                      r.workCardId ? (
                        <Link to={`/dispatch/workcards/${r.workCardId}`}>
                          {r.workCardNo || '查看工卡'}
                        </Link>
                      ) : (
                        '-'
                      ),
                  },
                  {
                    title: '物料',
                    dataIndex: 'materialId',
                    width: 220,
                    ellipsis: true,
                    hideInSearch: true,
                    render: (_, r) =>
                      [r.partCode, r.partName].filter(Boolean).join(' · ') || '—',
                  },
                  {
                    title: '状态',
                    dataIndex: 'status',
                    width: 110,
                    valueType: 'select',
                    fieldProps: { options: OUTSOURCING_STATUS_OPTIONS, allowClear: true },
                    valueEnum: OUTSOURCING_STATUS_VALUE_ENUM as any,
                    render: (_, r) => {
                      const e = OUTSOURCING_STATUS_VALUE_ENUM[r.status];
                      return e ? (
                        <Tag
                          color={
                            e.status === 'Success'
                              ? 'green'
                              : e.status === 'Warning'
                                ? 'gold'
                                : e.status === 'Processing'
                                  ? 'blue'
                                  : 'default'
                          }
                        >
                          {e.text}
                        </Tag>
                      ) : (
                        r.status
                      );
                    },
                  },
                  {
                    title: '发出时间',
                    dataIndex: 'issuedAt',
                    width: 160,
                    hideInSearch: true,
                    render: (_, r) =>
                      r.issuedAt ? new Date(r.issuedAt).toLocaleString() : '-',
                  },
                  {
                    title: '返回时间',
                    dataIndex: 'returnedAt',
                    width: 160,
                    hideInSearch: true,
                    render: (_, r) =>
                      r.returnedAt ? new Date(r.returnedAt).toLocaleString() : '-',
                  },
                  {
                    ...TABLE_ACTION_COLUMN_BASE,
                    width: 3 * 24 + 12 * 2,
                    render: (_, record) => (
                      <TableActions>
                        <TableActionButton
                          title="打开工卡"
                          icon={<EyeOutlined />}
                          onClick={() => navigate(`/dispatch/workcards/${record.workCardId}`)}
                        />
                        {(record.status === 'ISSUED' || record.status === 'IN_PROGRESS') && (
                          <TableActionButton
                            title="标记返回"
                            icon={<ReloadOutlined />}
                            onClick={() => markReturned(record.id, record.workCardId)}
                          />
                        )}
                        {record.status === 'RETURNED' && record.workCardId && (
                          <TableActionButton
                            title="重新接受"
                            icon={<CheckCircleOutlined />}
                            onClick={() => reAccept(record.workCardId)}
                          />
                        )}
                      </TableActions>
                    ),
                  },
                ]}
                request={async (params) => {
                  const res = await listOutsourcing({
                    status: params.status,
                    workCardId: params.workCardId,
                    page: params.current,
                    pageSize: params.pageSize,
                  });
                  return parseApiListResponse(res);
                }}
              />
            ),
          },
        ]}
      />

      <Drawer
        title={`齐套明细 · ${cardInfo?.workCardNo ?? drawerCard?.workCardNo ?? ''}`}
        size={760}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden
        extra={
          <Space>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={drawerLoading}
              onClick={() => void openDetail(drawerCard ?? {}, { keepFilter: true })}
            >
              刷新
            </Button>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => {
                if (!drawerCard?.id) return;
                setDrawerOpen(false);
                navigate(`/dispatch/workcards/${drawerCard.id}`);
              }}
            >
              打开工卡
            </Button>
            <Button
              type="primary"
              size="small"
              icon={<CheckCircleOutlined />}
              disabled={(drawerKit?._kitMissing ?? 0) === 0}
              onClick={() => void doConfirmKit()}
            >
              确认齐套满足
            </Button>
          </Space>
        }
      >
        <Descriptions
          size="small"
          column={2}
          styles={{
            label: { width: 84, color: 'rgba(0,0,0,0.45)', whiteSpace: 'nowrap' },
            content: { fontSize: 12.5 },
          }}
          style={{ marginBottom: 12 }}
          items={[
            {
              key: 'card',
              label: '工卡',
              children: (
                <Space size={6} wrap>
                  <Text strong>{cardInfo?.workCardNo ?? '-'}</Text>
                  {cardInfo?.name ? <Text type="secondary">{cardInfo.name}</Text> : null}
                </Space>
              ),
            },
            {
              key: 'order',
              label: '令号',
              children: cardInfo?.workshopOrderId ? (
                <Link to={`/plan/orders/${cardInfo.workshopOrderId}`}>
                  {cardInfo.workshopOrderNo || '查看令号'}
                </Link>
              ) : (
                '-'
              ),
            },
            {
              key: 'status',
              label: '状态',
              children: cardInfo?.status ? (
                <Tag color={statusTagColor(cardInfo.status)}>
                  {WORK_CARD_STATUS_VALUE_ENUM[cardInfo.status]?.text ?? cardInfo.status}
                </Tag>
              ) : (
                '-'
              ),
            },
            {
              key: 'workstation',
              label: '工位',
              children: cardInfo?.workstationName || '-',
            },
            {
              key: 'operation',
              label: '工序',
              children: cardInfo?.operationName || '-',
            },
            {
              key: 'plan',
              label: '计划时段',
              children: cardInfo?.plannedDate
                ? `${cardInfo.plannedDate} ${halfDayLabel}`
                : '-',
            },
            {
              key: 'priority',
              label: '优先级',
              children: cardInfo?.priority ? (
                <Tag
                  color={
                    SCHEDULE_PRIORITY_VALUE_ENUM[cardInfo.priority]?.status === 'Error'
                      ? 'red'
                      : SCHEDULE_PRIORITY_VALUE_ENUM[cardInfo.priority]?.status === 'Warning'
                        ? 'gold'
                        : 'default'
                  }
                >
                  {SCHEDULE_PRIORITY_VALUE_ENUM[cardInfo.priority]?.text ?? cardInfo.priority}
                </Tag>
              ) : (
                '-'
              ),
            },
            {
              key: 'hours',
              label: '标准工时',
              children: cardInfo?.standardHours != null ? `${cardInfo.standardHours} h` : '-',
            },
          ]}
        />
        {drawerKit && (
          <div style={{ marginBottom: 14 }}>
            <Progress
              percent={drawerKit._kitPercent ?? 0}
              status={
                (drawerKit._kitMissing ?? 0) > 0 ? 'exception' : 'success'
              }
              format={() =>
                `${drawerKit._kitSatisfied ?? 0}/${drawerKit._kitTotal ?? 0}`
              }
            />
            <Space size={8} wrap style={{ marginTop: 6 }}>
              <Text type="secondary">
                共 {drawerKit._kitTotal ?? 0} 项 · 已满足 {drawerKit._kitSatisfied ?? 0} 项
              </Text>
              {(drawerKit._kitMissing ?? 0) > 0 ? (
                <Tag color="red">缺 {drawerKit._kitMissing} 项</Tag>
              ) : (
                <Tag color="green">齐套已满足</Tag>
              )}
              {cardInfo?.status === 'KIT_SUSPENDED' ? <Tag color="orange">当前：齐套挂起</Tag> : null}
            </Space>
          </div>
        )}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          <Checkbox
            checked={drawerOnlyMissing}
            onChange={(event) => setDrawerOnlyMissing(event.target.checked)}
          >
            只看未满足（{missingCount}）
          </Checkbox>
          <Text type="secondary">
            需求 {drawerReqs.length} 项 · 未满足 {missingCount} 项
          </Text>
        </div>
        <Table
          size="small"
          rowKey="id"
          loading={drawerLoading}
          pagination={false}
          dataSource={shownReqs}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={drawerOnlyMissing ? '没有未满足项' : '该工卡暂无齐套需求'}
              />
            ),
          }}
          columns={[
            {
              title: '维度',
              dataIndex: 'dimension',
              width: 84,
              render: (v: string) => (
                <Tag color={DIMENSION_COLOR[v] ?? 'default'}>
                  {KIT_DIMENSION_OPTIONS.find((o) => o.value === v)?.label ?? v}
                </Tag>
              ),
            },
            {
              title: '物料 / 需求项',
              dataIndex: 'materialLabel',
              render: (_: unknown, r: KitRequirementRow) => renderRequirementMaterial(r),
            },
            {
              title: '委外',
              dataIndex: 'outsourcingId',
              width: 130,
              render: (_: unknown, r: KitRequirementRow) => renderRequirementOutsourcing(r),
            },
            {
              title: '满足',
              dataIndex: 'satisfied',
              width: 80,
              render: (v: boolean) => (
                <Tag color={v ? 'green' : 'red'}>{v ? '是' : '否'}</Tag>
              ),
            },
            {
              title: '操作',
              width: 84,
              render: (_: unknown, r: Record<string, any>) =>
                r.satisfied ? (
                  '-'
                ) : (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    onClick={() => void doConfirmKit([String(r.id)])}
                  >
                    标记满足
                  </Button>
                ),
            },
          ]}
        />
      </Drawer>
    </PageContainer>
  );
}
