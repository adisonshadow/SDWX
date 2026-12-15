/**
 * 呼叫流水
 *
 * - 类型按呼叫类型表显示中文（typeName），取不到时退回编码；工位显示「编号（名称）」；
 * - 可按工位、状态筛选；
 * - 未完成（已发出 / 已接受）的呼叫可以单条「完成」；
 * - 筛选栏最后的「一键完成全部」只处理当前筛选结果里的未完成呼叫。
 * 完成写 status=completed、completedAt、isResponded=true；没有接受人的补当前用户。
 */
import { PageContainer } from '@ant-design/pro-components';
import { CheckCircleOutlined } from '@ant-design/icons';
import { Button, Popconfirm, Select, Space, Table } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { crudList, crudUpdate } from '@/services/crud';
import { message, modal } from '@/utils/antdAppApis';
import { useUserStore } from '@/store/useUserStore';

const STATUS: Record<string, string> = {
  sent: '已发出',
  accepted: '已接受',
  completed: '处理完成',
  cancelled: '已取消',
};

/** 未完成：没有状态也按「已发出」对待，保持和状态列一致 */
function isUnfinished(row: LogRow): boolean {
  return !row.status || row.status === 'sent' || row.status === 'accepted';
}

interface LogRow {
  id: string;
  callType?: string;
  callContent?: string;
  callerName?: string;
  workstationId?: string;
  callTime?: string;
  status?: string;
  acceptedBy?: string;
  acceptedAt?: string;
  completedAt?: string;
}

interface CallTypeRow {
  typeCode?: string;
  typeName?: string;
}

interface WorkstationRow {
  id: string;
  stationNo?: string;
  name?: string;
}

/** 工位显示：OP02-1（故检1工位（小件）） */
function stationLabel(station: WorkstationRow): string {
  const no = station.stationNo?.trim();
  const name = station.name?.trim();
  if (no && name) return `${no}（${name}）`;
  return no || name || station.id;
}

interface CallFilters {
  status?: string;
  workstationId?: string;
}

/** 按当前筛选条件分页拉全部未完成呼叫（sent / accepted），最多 50 页 */
async function listFilteredUnfinished(filters: CallFilters): Promise<LogRow[]> {
  const rows: LogRow[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 50; page += 1) {
    const res = await crudList<LogRow>('service', 'NotificationLog', {
      page,
      pageSize: 100,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.workstationId ? { workstationId: filters.workstationId } : {}),
    });
    const items = res.data.items ?? [];
    for (const row of items) {
      if (!isUnfinished(row) || seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    const hasNext = res.data.pagination ? res.data.pagination.hasNext : items.length >= 100;
    if (!hasNext) break;
  }
  return rows;
}

export default function CallLogsPage() {
  const user = useUserStore((s) => s.user);
  const [status, setStatus] = useState<string>();
  const [workstationId, setWorkstationId] = useState<string>();
  const [items, setItems] = useState<LogRow[]>([]);
  const [typeNames, setTypeNames] = useState<Map<string, string>>(new Map());
  const [workstations, setWorkstations] = useState<WorkstationRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [completingId, setCompletingId] = useState<string>();

  const stationById = useMemo(() => {
    const map = new Map<string, string>();
    for (const station of workstations) map.set(station.id, stationLabel(station));
    return map;
  }, [workstations]);

  const load = useCallback(() => {
    setLoading(true);
    crudList<LogRow>('service', 'NotificationLog', {
      pageSize: 100,
      ...(status ? { status } : {}),
      ...(workstationId ? { workstationId } : {}),
    })
      .then((res) => setItems(res.data.items ?? []))
      .catch((e: Error) => message.error(e.message))
      .finally(() => setLoading(false));
  }, [status, workstationId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    crudList<CallTypeRow>('service', 'CallType', { pageSize: 100 })
      .then((res) => {
        const map = new Map<string, string>();
        for (const row of res.data.items ?? []) {
          if (!row.typeCode) continue;
          map.set(row.typeCode, row.typeName || row.typeCode);
        }
        setTypeNames(map);
      })
      .catch(() => undefined);
    crudList<WorkstationRow>('master', 'Workstation', { pageSize: 100 })
      .then((res) => setWorkstations(res.data.items ?? []))
      .catch(() => undefined);
  }, []);

  /** 完成的写回字段；原本没有接受人的，把当前用户记成接受人 */
  const completeBody = (row: LogRow): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      status: 'completed',
      completedAt: new Date().toISOString(),
      isResponded: true,
    };
    const me = user?.name || user?.username;
    if (!row.acceptedBy && me) body.acceptedBy = me;
    return body;
  };

  const completeOne = async (row: LogRow) => {
    setCompletingId(row.id);
    try {
      await crudUpdate('service', 'NotificationLog', row.id, completeBody(row));
      message.success('已标记处理完成');
      load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setCompletingId(undefined);
    }
  };

  const completeAll = async () => {
    let rows: LogRow[];
    try {
      rows = await listFilteredUnfinished({ status, workstationId });
    } catch (e) {
      message.error((e as Error).message);
      return;
    }
    if (rows.length === 0) {
      message.info('当前筛选结果里没有未完成的呼叫');
      return;
    }
    const scope = [
      workstationId ? `工位 ${stationById.get(workstationId) ?? workstationId}` : '',
      status ? `状态 ${STATUS[status] ?? status}` : '',
    ]
      .filter(Boolean)
      .join('，');
    modal.confirm({
      title: '一键完成全部',
      content: `${scope ? `筛选条件：${scope}。` : ''}将把当前筛选结果里的 ${rows.length} 条未完成呼叫标记为处理完成，确定继续？`,
      okText: '全部完成',
      cancelText: '取消',
      onOk: async () => {
        let done = 0;
        let failed = 0;
        for (const row of rows) {
          try {
            await crudUpdate('service', 'NotificationLog', row.id, completeBody(row));
            done += 1;
          } catch {
            failed += 1;
          }
        }
        if (failed > 0) message.warning(`完成 ${done} 条，失败 ${failed} 条`);
        else message.success(`已完成 ${done} 条`);
        load();
      },
    });
  };

  return (
    <PageContainer
      extra={
        <Space wrap>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="工位"
            style={{ width: 240 }}
            value={workstationId}
            onChange={setWorkstationId}
            options={workstations.map((station) => ({ value: station.id, label: stationLabel(station) }))}
          />
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 160 }}
            value={status}
            onChange={setStatus}
            options={Object.entries(STATUS).map(([value, label]) => ({ value, label }))}
          />
          <Button onClick={completeAll}>一键完成全部</Button>
        </Space>
      }
    >
      <Table
        rowKey="id"
        dataSource={items}
        loading={loading}
        pagination={false}
        columns={[
          { title: '时间', dataIndex: 'callTime' },
          {
            title: '工位',
            dataIndex: 'workstationId',
            render: (v: string) => (v ? stationById.get(v) ?? v : '-'),
          },
          {
            title: '类型',
            dataIndex: 'callType',
            render: (v: string) => (v ? typeNames.get(v) ?? v : '-'),
          },
          { title: '内容', dataIndex: 'callContent' },
          { title: '呼叫人', dataIndex: 'callerName' },
          { title: '状态', dataIndex: 'status', render: (v: string) => STATUS[v] ?? v ?? '已发出' },
          { title: '接受人', dataIndex: 'acceptedBy' },
          { title: '接受时间', dataIndex: 'acceptedAt' },
          { title: '完成时间', dataIndex: 'completedAt' },
          {
            title: '操作',
            key: 'action',
                  width: 100,
            render: (_, row: LogRow) =>
              isUnfinished(row) ? (
                <Popconfirm
                  title="确认完成"
                  description="把这条呼叫标记为处理完成？"
                  okText="完成"
                  cancelText="取消"
                  onConfirm={() => completeOne(row)}
                >
                      <Button
                        type="link"
                        size="small"
                        icon={<CheckCircleOutlined />}
                        loading={completingId === row.id}
                      >
                    完成
                  </Button>
                </Popconfirm>
              ) : null,
          },
        ]}
      />
    </PageContainer>
  );
}
