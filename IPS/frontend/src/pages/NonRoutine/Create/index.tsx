/**
 * 创建非例行工卡（Insert）— FixHeaderPage 向导（参考令号投产页：左表单 + 右预览）
 *
 * 选令号 / 参照工序 / 工位 / 优先级 / 管道插入位 → 右侧插单预览 + 影响评估 → POST /workcards/non-routine
 */
import {
  ProForm,
  ProFormDigit,
  ProFormInstance,
  ProFormSelect,
  ProFormText,
  ProFormTextArea,
} from '@ant-design/pro-components';
import { Alert, Button, Card, Space, Table, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import FixHeaderPage from '@/components/FixHeaderPage';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import {
  SCHEDULE_PRIORITY_VALUE_ENUM,
  WORKSHOP_ORDER_STATUS_OPTIONS,
  WORK_CARD_STATUS_VALUE_ENUM,
} from '@/constants/enums';
import { getOrderOverview } from '@/services/orders';
import { crudList } from '@/services/crud';
import { createNonRoutineCard, listWorkCards } from '@/services/workcards';
import { listWorkstations } from '@/services/workstation';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  parseApiListResponse,
} from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { NON_ROUTINE_PRIORITY_OPTIONS } from '../schema';
import './index.scss';

interface ImpactRow {
  id?: string;
  workCardNo?: string;
  status?: string;
  priority?: string;
  pipelineOrder?: number | null;
  displaced?: boolean;
}

interface SelectOption {
  label: string;
  value: string;
}

/** 卡片分区标题：序号 + 标题 + 说明（与令号投产页一致） */
function SectionTitle({
  index,
  title,
  desc,
}: {
  index: number;
  title: string;
  desc?: string;
}) {
  return (
    <div className="non-routine-section">
      <span className="non-routine-section__index">{index}</span>
      <div>
        <div className="non-routine-section__title">{title}</div>
        {desc ? <div className="non-routine-section__desc">{desc}</div> : null}
      </div>
    </div>
  );
}

/** 标签后的跳转链接（新窗口打开，避免丢失表单内容） */
function LabelLink({
  href,
  children,
}: {
  href?: string;
  children: React.ReactNode;
}) {
  if (!href) return null;
  return (
    <Button
      type="link"
      size="small"
      href={href}
      target="_blank"
      rel="noreferrer"
      style={{ padding: 0, height: 'auto', fontSize: 12 }}
    >
      {children}
    </Button>
  );
}

const ORDER_STATUS_LABEL = new Map(
  WORKSHOP_ORDER_STATUS_OPTIONS.map((option) => [option.value, option.label]),
);

export default function NonRoutineCreate() {
  const navigate = useNavigate();
  const formRef = useRef<ProFormInstance>(null);
  const [submitting, setSubmitting] = useState(false);

  const [orderOptions, setOrderOptions] = useState<SelectOption[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [operationOptions, setOperationOptions] = useState<SelectOption[]>([]);
  const [operationLoading, setOperationLoading] = useState(false);
  const [workstationOptions, setWorkstationOptions] = useState<SelectOption[]>([]);
  const [workstationsLoading, setWorkstationsLoading] = useState(false);

  const [formValues, setFormValues] = useState<Record<string, unknown>>({
    priority: 'NON_ROUTINE',
    pipelineOrder: 1,
    standardHours: 4,
  });
  const [impact, setImpact] = useState<ImpactRow[]>([]);
  const [impactLoading, setImpactLoading] = useState(false);

  // 车间令号：仅列出未完工/未取消的令号（后端对完工/取消令号会拒绝新建非例行）
  useEffect(() => {
    let active = true;
    setOrdersLoading(true);
    void (async () => {
      try {
        const res = await crudList('production', 'WorkshopOrder');
        const { items } = parseApiListResponse<{
          id?: string;
          workshopOrderNo: string;
          name?: string;
          status?: string;
        }>(res);
        const options = items
          .filter(
            (item) =>
              item.id && !['COMPLETED', 'CANCELLED'].includes(String(item.status ?? '').toUpperCase()),
          )
          .map((item) => {
            const status = item.status
              ? ` · ${ORDER_STATUS_LABEL.get(item.status) ?? item.status}`
              : '';
            return {
              label: `${item.workshopOrderNo}${item.name ? `（${item.name}）` : ''}${status}`,
              value: item.id!,
            };
          });
        if (active) setOrderOptions(options);
      } catch {
        if (active) setOrderOptions([]);
      } finally {
        if (active) setOrdersLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // 目标工位
  useEffect(() => {
    let active = true;
    setWorkstationsLoading(true);
    void (async () => {
      try {
        const res = await listWorkstations();
        const { items } = parseApiListResponse<{
          id?: string;
          stationNo: string;
          name?: string;
        }>(res);
        if (active) {
          setWorkstationOptions(
            items
              .filter((item) => item.id)
              .map((item) => ({
                label: `${item.stationNo}${item.name ? `（${item.name}）` : ''}`,
                value: item.id!,
              })),
          );
        }
      } catch {
        if (active) setWorkstationOptions([]);
      } finally {
        if (active) setWorkstationsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  /** 参照工序：取该令号工卡关联的工序实例；无则兜底全量工序实例 */
  const loadOperations = async (orderId?: string) => {
    setOperationOptions([]);
    if (!orderId) return;
    setOperationLoading(true);
    try {
      const opts: SelectOption[] = [];
      const seen = new Set<string>();
      const res = await getOrderOverview(orderId);
      if (isApiSuccess(res)) {
        const data = getApiData<{
          workCards?: Array<{
            operationInstanceId?: string;
            workCardNo?: string;
            name?: string;
            operationName?: string;
          }>;
        }>(res);
        for (const c of data?.workCards ?? []) {
          const oid = c.operationInstanceId;
          if (!oid || seen.has(oid)) continue;
          seen.add(oid);
          opts.push({
            label: c.operationName || c.name || `${c.workCardNo ?? '工卡'} 关联工序`,
            value: oid,
          });
        }
      }
      if (opts.length === 0) {
        const all = await crudList('production', 'OperationInstance', { pageSize: 50 });
        const { items } = parseApiListResponse<{
          id?: string;
          name?: string;
          sourceNodeNo?: string;
        }>(all);
        for (const item of items) {
          if (!item.id) continue;
          opts.push({
            label: item.name || item.sourceNodeNo || item.id,
            value: item.id,
          });
        }
      }
      setOperationOptions(opts);
    } catch {
      setOperationOptions([]);
    } finally {
      setOperationLoading(false);
    }
  };

  /** 影响评估：取目标工位当前待接受/待修/修理中工卡，按管道序近似判断是否被挤占 */
  const refreshImpact = async (valuesOverride?: Record<string, unknown>): Promise<ImpactRow[]> => {
    const values = valuesOverride ?? formRef.current?.getFieldsValue?.() ?? {};
    const workstationId = values.workstationId as string | undefined;
    const pipelineOrder = Number(values.pipelineOrder ?? 1);
    if (!workstationId) {
      setImpact([]);
      return [];
    }
    setImpactLoading(true);
    try {
      const res = await listWorkCards({ workstationId, pageSize: 100 });
      const items = parseApiListResponse<ImpactRow>(res).items.filter((c) =>
        ['PENDING_ACCEPT', 'PENDING_REPAIR', 'REPAIRING'].includes(c.status ?? ''),
      );
      const sorted = [...items].sort(
        (a, b) => (a.pipelineOrder ?? 999) - (b.pipelineOrder ?? 999),
      );
      const rows = sorted.map((c) => ({
        ...c,
        displaced: (c.pipelineOrder ?? 999) >= pipelineOrder,
      }));
      setImpact(rows);
      return rows;
    } catch {
      setImpact([]);
      return [];
    } finally {
      setImpactLoading(false);
    }
  };

  // 预览派生值
  const orderLabel =
    orderOptions.find((option) => option.value === formValues.workshopOrderId)?.label ?? '—';
  const operationLabel =
    operationOptions.find((option) => option.value === formValues.operationInstanceId)?.label ??
    '—';
  const workstationLabel =
    workstationOptions.find((option) => option.value === formValues.workstationId)?.label ?? '—';
  const priorityLabel =
    NON_ROUTINE_PRIORITY_OPTIONS.find((option) => option.value === formValues.priority)?.label ??
    '—';
  const rawPipelineOrder = Number(formValues.pipelineOrder ?? 1);
  const pipelineOrder =
    Number.isFinite(rawPipelineOrder) && rawPipelineOrder > 0 ? rawPipelineOrder : 1;
  const parsedHours = Number(formValues.standardHours);
  const standardHours =
    Number.isFinite(parsedHours) && parsedHours > 0 ? parsedHours : undefined;
  const operationNamePreview = formValues.operationName
    ? String(formValues.operationName)
    : operationLabel !== '—'
      ? `${operationLabel}（非例行）`
      : '留空则沿用参照工序名称 +（非例行）';
  const displaced = impact.filter((row) => row.displaced);
  // 管道序号可能不连续（历史删除/重排后会留空档），排到末尾应取「当前最大序号 + 1」
  const maxPipelineOrder = impact.reduce(
    (max, row) => Math.max(max, Number(row.pipelineOrder ?? 0)),
    0,
  );
  const endPipelineOrder = maxPipelineOrder + 1;
  const impactText = !formValues.workstationId
    ? '选择目标工位后预览'
    : impactLoading
      ? '评估中…'
      : `管道当前 ${impact.length} 张，预计挤占 ${displaced.length} 张`;
  const ready = Boolean(
    formValues.workshopOrderId &&
      formValues.operationInstanceId &&
      formValues.workstationId &&
      formValues.priority &&
      formValues.pipelineOrder,
  );

  const wbsHref = formValues.workshopOrderId
    ? `/plan/wbs?orderId=${encodeURIComponent(String(formValues.workshopOrderId))}`
    : undefined;

  const submit = async (values: Record<string, unknown>) => {
    const body = {
      workshopOrderId: String(values.workshopOrderId),
      operationInstanceId: String(values.operationInstanceId),
      workstationId: String(values.workstationId),
      priority: (values.priority as 'NON_ROUTINE' | 'URGENT') || 'NON_ROUTINE',
      pipelineOrder: values.pipelineOrder ? Number(values.pipelineOrder) : 1,
      operationName: values.operationName ? String(values.operationName) : undefined,
      standardHours: values.standardHours ? Number(values.standardHours) : undefined,
      remark: values.remark ? String(values.remark) : undefined,
    };

    // 打开确认前重新评估一次，避免用旧的影响数据
    const rows = await refreshImpact(values);
    const displacedRows = rows.filter((row) => row.displaced);
    modal.confirm({
      title: '确认插单 Insert？',
      width: 560,
      okText: '确认插单',
      cancelText: '取消',
      content: (
        <div>
          <p style={{ marginBottom: 8 }}>
            将 <strong>{operationNamePreview}</strong> 插入{' '}
            <strong>{workstationLabel}</strong> 管道第 <strong>{body.pipelineOrder}</strong> 位
            {displacedRows.length > 0
              ? `，预计挤占 ${displacedRows.length} 张后序工卡（顺延由引擎处理）。`
              : '，当前管道无后序工卡。'}
          </p>
          <p style={{ marginBottom: 8, color: 'rgba(0,0,0,0.65)' }}>
            工卡将以「待接受」状态创建，并在单台计划 WBS「1.09 异常返工/追加排故」分支生成独立任务（不预占计划时段）。
          </p>
          {displacedRows.length > 0 && (
            <Table
              size="small"
              pagination={false}
              rowKey="id"
              dataSource={displacedRows.slice(0, 5)}
              columns={[
                { title: '工卡', dataIndex: 'workCardNo' },
                {
                  title: '原位置',
                  dataIndex: 'pipelineOrder',
                  width: 80,
                  render: (v) => (v != null ? `#${v}` : '-'),
                },
              ]}
            />
          )}
        </div>
      ),
      onOk: async () => {
        setSubmitting(true);
        try {
          const res = await createNonRoutineCard(body);
          if (!isApiSuccess(res)) {
            message.error(getApiErrorMessage(res, '创建失败'));
            return;
          }
          const data = getApiData<{ id?: string }>(res);
          message.success('非例行工卡已创建并插入管道');
          navigate(data?.id ? `/dispatch/workcards/${data.id}` : '/dispatch/non-routine');
        } catch (e) {
          message.error((e as Error)?.message || '创建失败');
        } finally {
          setSubmitting(false);
        }
      },
    });
  };

  return (
    <FixHeaderPage
      title={<PageContainerTitleWithBack title="创建非例行工卡" backTo="/dispatch/non-routine" />}
      extra={
        <Space>
          <Button onClick={() => navigate('/dispatch/non-routine')}>取消</Button>
          <Button type="primary" loading={submitting} onClick={() => formRef.current?.submit()}>
            确认插单
          </Button>
        </Space>
      }
    >
      <div className="non-routine-page">
        <div className="non-routine-hero">
          <div className="non-routine-hero__title">新建非例行工卡（插单 Insert）</div>
          <div className="non-routine-hero__desc">
            选择已有车间令号与参照工序，填写非例行工序名称、预计工时、目标工位与插入位置；确认后将以「待接受」状态插入工位管道，并在单台计划
            WBS「1.09 异常返工/追加排故」分支生成独立任务（新建独立工序实例，不复用参照工序）。非例行属直接插单，不预占计划时段；低优先级/后序工卡顺延由排产引擎处理。
          </div>
        </div>

        <ProForm
          formRef={formRef}
          layout="vertical"
          submitter={false}
          onFinish={submit}
          initialValues={{ priority: 'NON_ROUTINE', pipelineOrder: 1, standardHours: 4 }}
          onValuesChange={(changed, allValues) => {
            setFormValues(allValues);
            if ('workshopOrderId' in changed) {
              formRef.current?.setFieldsValue({ operationInstanceId: undefined });
              void loadOperations(changed.workshopOrderId as string | undefined);
            }
            if ('workstationId' in changed || 'pipelineOrder' in changed) {
              void refreshImpact(allValues);
            }
          }}
        >
          <div className="non-routine-layout">
            <div className="non-routine-main">
              <Card
                className="non-routine-card"
                title={
                  <SectionTitle
                    index={1}
                    title="选择令号与参照工序"
                    desc="非例行工卡挂靠已有车间令号；参照工序用于复制标准工序"
                  />
                }
              >
                <div className="non-routine-grid">
                  <ProFormSelect
                    name="workshopOrderId"
                    label={
                      <Space size={2}>
                        车间令号
                        <LabelLink href="/plan/orders/launch">去令号投产</LabelLink>
                      </Space>
                    }
                    placeholder="请选择车间令号（仅未完工/未取消）"
                    rules={[{ required: true, message: '请选择令号' }]}
                    options={orderOptions}
                    fieldProps={{
                      showSearch: true,
                      optionFilterProp: 'label',
                      loading: ordersLoading,
                    }}
                    extra="仅列出未完工/未取消的令号；无可用令号时请先到「令号投产」创建"
                  />
                  <ProFormSelect
                    name="operationInstanceId"
                    label={
                      <Space size={2}>
                        参照工序实例
                        <LabelLink href={wbsHref}>查看单台计划</LabelLink>
                      </Space>
                    }
                    placeholder="请先选择令号"
                    rules={[{ required: true, message: '请选择参照工序实例' }]}
                    dependencies={['workshopOrderId']}
                    options={operationOptions}
                    fieldProps={{
                      showSearch: true,
                      optionFilterProp: 'label',
                      loading: operationLoading,
                    }}
                    extra="非例行会新建独立工序实例（复制该工序的标准工序），关联到 1.09 异常返工 WBS 分支"
                  />
                  <div className="non-routine-col-full">
                    <ProFormText
                      name="operationName"
                      label="非例行工序名称"
                      placeholder="留空则沿用参照工序名称 +（非例行）"
                      fieldProps={{ maxLength: 120 }}
                      extra="显示在工卡、WBS 节点与管道中；建议写明具体排故/返工内容，便于工位识别"
                    />
                  </div>
                </div>
              </Card>

              <Card
                className="non-routine-card"
                title={
                  <SectionTitle
                    index={2}
                    title="插单位置与排程参数"
                    desc="目标工位、管道插入位、优先级与预计工时"
                  />
                }
              >
                <div className="non-routine-grid">
                  <ProFormSelect
                    name="workstationId"
                    label={
                      <Space size={2}>
                        目标工位
                        <LabelLink href="/master/workstations">工位配置</LabelLink>
                      </Space>
                    }
                    placeholder="请选择目标工位"
                    rules={[{ required: true, message: '请选择工位' }]}
                    options={workstationOptions}
                    fieldProps={{
                      showSearch: true,
                      optionFilterProp: 'label',
                      loading: workstationsLoading,
                    }}
                  />
                  <ProFormDigit
                    name="pipelineOrder"
                    label="插入管道位置"
                    min={1}
                    fieldProps={{ precision: 0 }}
                    rules={[{ required: true, message: '请填写插入位置' }]}
                    extra={
                      formValues.workstationId
                        ? `例如填 2 表示插入队列第 2 位；当前管道 ${impact.length} 张${
                            maxPipelineOrder ? `（最大序号 ${maxPipelineOrder}）` : ''
                          }，填 ${endPipelineOrder} 即排在末尾`
                        : '例如填 2 表示插入队列第 2 位；选择目标工位后可预览当前管道'
                    }
                  />
                  <ProFormSelect
                    name="priority"
                    label="优先级"
                    rules={[{ required: true, message: '请选择优先级' }]}
                    options={NON_ROUTINE_PRIORITY_OPTIONS}
                    extra="「非例行」按常规插单；「紧急」提高处理优先级；后序顺延由排产引擎执行"
                  />
                  <ProFormDigit
                    name="standardHours"
                    label="预计工时（h）"
                    min={0.5}
                    max={720}
                    fieldProps={{ precision: 2 }}
                    extra="默认 4h；同步工卡/WBS 预计工时。非例行不预占计划时段（可在单台计划 WBS 调整时段/工时）"
                  />
                  <div className="non-routine-col-full">
                    <ProFormTextArea
                      name="remark"
                      label="备注"
                      placeholder="可选：排故情况、注意事项、需协调的资源等"
                      fieldProps={{ rows: 2, maxLength: 500, showCount: true }}
                    />
                  </div>
                </div>
              </Card>

              <Card
                className="non-routine-card"
                title={
                  <SectionTitle
                    index={3}
                    title="影响评估"
                    desc="以当前管道序 ≥ 插入位近似评估；标红行为预计被挤占/顺延的候选工卡"
                  />
                }
                extra={
                  <Button size="small" loading={impactLoading} onClick={() => void refreshImpact()}>
                    刷新预览
                  </Button>
                }
              >
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 12 }}
                  title="请核对标红工卡：实际顺延由排产引擎执行；本页仅按当前管道序做插入前预估。"
                />
                <Table
                  size="small"
                  rowKey="id"
                  loading={impactLoading}
                  pagination={false}
                  scroll={{ x: 620 }}
                  dataSource={impact}
                  locale={{
                    emptyText: formValues.workstationId
                      ? '该工位当前无待接受/待修/修理中工卡'
                      : '请先选择目标工位以预览管道',
                  }}
                  rowClassName={(row) => (row.displaced ? 'non-routine-impact-displaced' : '')}
                  columns={[
                    {
                      title: '位置',
                      dataIndex: 'pipelineOrder',
                      width: 70,
                      render: (v) => (v != null ? `#${v}` : '-'),
                    },
                    { title: '工卡号', dataIndex: 'workCardNo' },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 100,
                      render: (v: string) => {
                        const e = WORK_CARD_STATUS_VALUE_ENUM[v];
                        return e ? <Tag>{e.text}</Tag> : v;
                      },
                    },
                    {
                      title: '优先级',
                      dataIndex: 'priority',
                      width: 100,
                      render: (v: string) => {
                        const e = SCHEDULE_PRIORITY_VALUE_ENUM[v];
                        if (!e) return v || '-';
                        return (
                          <Tag color={e.status === 'Error' ? 'red' : e.status === 'Warning' ? 'gold' : 'default'}>
                            {e.text}
                          </Tag>
                        );
                      },
                    },
                    {
                      title: '影响',
                      dataIndex: 'displaced',
                      width: 100,
                      render: (v: boolean) =>
                        v ? <Tag color="red">将被挤占</Tag> : <Tag color="green">不受影响</Tag>,
                    },
                  ]}
                />
              </Card>
            </div>

            <aside className="non-routine-side">
              <Card
                size="small"
                className="non-routine-summary"
                title="插单预览"
                extra={ready ? <Tag color="green">信息完整</Tag> : <Tag color="orange">待完善</Tag>}
              >
                <div className="non-routine-summary__row">
                  <span>车间令号</span>
                  <b title={orderLabel}>{orderLabel}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>参照工序</span>
                  <b title={operationLabel}>{operationLabel}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>工序名称</span>
                  <b title={operationNamePreview}>{operationNamePreview}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>目标工位</span>
                  <b title={workstationLabel}>{workstationLabel}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>插入位置</span>
                  <b>
                    第 {pipelineOrder} 位
                    {formValues.workstationId ? `（当前管道 ${impact.length} 张）` : ''}
                  </b>
                </div>
                <div className="non-routine-summary__row">
                  <span>优先级</span>
                  <b>{priorityLabel}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>预计工时</span>
                  <b>{standardHours != null ? `${standardHours} h` : '—'}</b>
                </div>
                <div className="non-routine-summary__row">
                  <span>影响评估</span>
                  <b style={displaced.length > 0 ? { color: '#cf1322' } : undefined}>
                    {impactText}
                  </b>
                </div>
                <div className="non-routine-summary__hint">
                  {displaced.length > 0
                    ? `预计挤占 ${displaced.length} 张后序工卡，顺延由排产引擎处理；请在左侧「影响评估」核对清单。`
                    : '不预占计划时段；以「待接受」插入工位管道后，后续顺延由排产引擎处理。'}
                </div>
                <Button
                  type="primary"
                  block
                  size="large"
                  loading={submitting}
                  disabled={!ready}
                  onClick={() => formRef.current?.submit()}
                >
                  确认插单
                </Button>
              </Card>

              <Card size="small" title="将执行">
                <ol className="non-routine-steps">
                  <li>新建独立工序实例（复制参照工序的标准工序，不复用原实例）</li>
                  <li>
                    在单台计划 WBS「1.09 异常返工/追加排故」分支生成独立任务与节点
                  </li>
                  <li>
                    以「待接受」状态插入目标工位管道第 {Number.isFinite(pipelineOrder) ? pipelineOrder : 1}{' '}
                    位（不预占计划时段）
                  </li>
                  <li>低优先级/后序工卡顺延由排产引擎处理</li>
                </ol>
              </Card>
            </aside>
          </div>
        </ProForm>
      </div>
    </FixHeaderPage>
  );
}
