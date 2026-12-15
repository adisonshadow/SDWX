/**
 * 工序详情：属性 / 工步DAG / 物料 / 引用
 */
import { DeleteOutlined, EditOutlined, EyeOutlined, PlusOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PageContainer } from '@ant-design/pro-components';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { DagPreview } from '@/components/craft/DagPreview';
import { MaterialPicker } from '@/components/material/MaterialPicker';
import { VersionActions } from '@/components/craft/VersionActions';
import { VersionStatusTag } from '@/components/craft/VersionStatusTag';
import {
  DAG_EDGE_TYPE_OPTIONS,
  OPERATION_CATEGORY_OPTIONS,
  REPAIR_METHOD_OPTIONS,
} from '@/constants/enums';
import {
  cloneProcessOperation,
  deleteProcessStep,
  getProcessOperationBundle,
  obsoleteProcessOperation,
  publishProcessOperation,
  reviseProcessOperation,
  saveProcessOperationStructure,
} from '@/services/craft';
import { listInspectionItems, deleteInspectionItem } from '@/services/inspection';
import { listWorkstationsCrud } from '@/services/workstation';
import { hasDagCycle } from '@/utils/dagCycleCheck';
import {
  getApiData,
  getApiErrorMessage,
  isApiSuccess,
  parseApiListResponse,
} from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';

type StepRow = {
  /** 已落库 id；新建未保存时为空 */
  id?: string;
  clientKey: string;
  stepNo: string;
  name?: string | null;
  remark?: string | null;
  sortOrder?: number;
  isInspectionPoint?: boolean;
  isMandatoryInspection?: boolean;
  inspectionSpec?: string | null;
  standardHours?: string | number | null;
};

type EdgeRow = {
  key: string;
  fromClientKey: string;
  toClientKey: string;
  edgeType: string;
};

type MatRow = {
  key: string;
  materialId: string;
  quantity?: number;
  kitCheck?: boolean;
  unit?: string | null;
  /** 后端补充：物料主数据与 BOM 位置（只读展示） */
  material?: {
    materialNo?: string | null;
    name?: string | null;
    unit?: string | null;
    role?: string | null;
    tags?: Array<{ tagCode: string; tagName: string; tagGroup?: string; color?: string | null }>;
  } | null;
  tags?: Array<{ tagCode: string; tagName: string; tagGroup?: string; color?: string | null }>;
  bomItemNo?: string | null;
  bomPath?: string | null;
  matchState?: 'MATCHED' | 'NOT_IN_BOM' | 'BOM_UNKNOWN';
};

let seq = 0;
const nk = (p = 'k') => `${p}-${Date.now()}-${++seq}`;

export default function ProcessOperationDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [operation, setOperation] = useState<Record<string, any> | null>(null);
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [edges, setEdges] = useState<EdgeRow[]>([]);
  const [materials, setMaterials] = useState<MatRow[]>([]);
  const [refs, setRefs] = useState<Record<string, any>[]>([]);
  const [stations, setStations] = useState<{ label: string; value: string }[]>([]);
  const [form] = Form.useForm();

  const readonly = operation?.versionStatus !== 'DRAFT';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getProcessOperationBundle(id);
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res) || '加载失败');
        return;
      }
      const data = getApiData<{
        operation: any;
        steps: any[];
        stepEdges: any[];
        materials: any[];
        bopRefs?: Record<string, any>[];
      }>(res);
      setOperation(data?.operation ?? null);
      form.setFieldsValue({
        name: data?.operation?.name,
        category: data?.operation?.category,
        standardHours: data?.operation?.standardHours,
        prepareHours: data?.operation?.prepareHours,
        assistHours: data?.operation?.assistHours,
        kitRequired: data?.operation?.kitRequired,
        defaultWorkstationId: data?.operation?.defaultWorkstationId,
      });
      const stepRows: StepRow[] = (data?.steps ?? []).map((s) => ({
        id: s.id,
        clientKey: s.id,
        stepNo: s.stepNo,
        name: s.name,
        remark: s.remark,
        sortOrder: s.sortOrder ?? 0,
        isInspectionPoint: !!s.isInspectionPoint,
        isMandatoryInspection: !!s.isMandatoryInspection,
        inspectionSpec: s.inspectionSpec,
        standardHours: s.standardHours,
      }));
      setSteps(stepRows);
      const keyById = new Map(stepRows.map((s) => [s.clientKey, s.clientKey]));
      setEdges(
        (data?.stepEdges ?? []).map((e: any) => ({
          key: e.id || nk('e'),
          fromClientKey: keyById.get(e.fromStepId) || e.fromStepId,
          toClientKey: keyById.get(e.toStepId) || e.toStepId,
          edgeType: e.edgeType || 'NORMAL',
        })),
      );
      setMaterials(
        (data?.materials ?? []).map((m: any) => ({
          key: m.id || nk('m'),
          materialId: m.materialId,
          quantity: m.quantity != null ? Number(m.quantity) : 1,
          kitCheck: !!m.kitCheck,
          unit: m.unit ?? null,
          material: m.material ?? null,
          tags: m.tags ?? [],
          bomItemNo: m.bomItemNo ?? null,
          bomPath: m.bomPath ?? null,
          matchState: m.matchState ?? 'BOM_UNKNOWN',
        })),
      );

      // BOP 引用由后端聚合返回（含方案名称/机型/修理方式/版本/状态）
      setRefs((data?.bopRefs ?? []) as Record<string, any>[]);
    } finally {
      setLoading(false);
    }
  }, [id, form]);

  useEffect(() => {
    void load();
    void listWorkstationsCrud({ pageSize: 200 }).then((res) => {
      const list = parseApiListResponse(res);
      setStations(
        (list.data || []).map((s: any) => ({
          value: s.id,
          label: `${s.stationNo || ''} ${s.name || ''}`.trim(),
        })),
      );
    });
  }, [load]);

  const stepOptions = useMemo(
    () =>
      steps.map((s) => ({
        value: s.clientKey,
        label: s.name ? `${s.stepNo} ${s.name}` : s.stepNo,
      })),
    [steps],
  );

  const handleSave = async () => {
    if (
      hasDagCycle(
        steps.map((s) => s.clientKey),
        edges.map((e) => ({ fromId: e.fromClientKey, toId: e.toClientKey })),
      )
    ) {
      message.error('工步网络存在环路');
      return;
    }
    const values = await form.validateFields();
    setSaving(true);
    try {
      const res = await saveProcessOperationStructure(id, {
        operation: values,
        steps: steps.map((s) => ({
          id: s.id,
          clientKey: s.clientKey,
          stepNo: s.stepNo,
          name: s.name,
          remark: s.remark,
          sortOrder: s.sortOrder,
          isInspectionPoint: s.isInspectionPoint,
          isMandatoryInspection: s.isMandatoryInspection,
          inspectionSpec: s.inspectionSpec,
          standardHours: s.standardHours,
        })),
        edges: edges.map(({ fromClientKey, toClientKey, edgeType }) => ({
          fromClientKey,
          toClientKey,
          edgeType,
        })),
        materials: materials
          .filter((m) => m.materialId)
          .map(({ materialId, quantity, kitCheck, unit }) => ({
            materialId,
            quantity,
            kitCheck,
            unit: unit ?? null,
          })),
      });
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res) || '保存失败');
        return;
      }
      message.success('已保存');
      await load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer
      loading={loading}
      title={
        <PageContainerTitleWithBack
          title={`工序 · ${operation?.name ? `${operation.name}（${operation?.operationNo ?? ''}）` : operation?.operationNo ?? ''}`}
          backTo="/craft/operations"
        />
      }
      subTitle={
        <Space>
          <span>v{operation?.version ?? '-'}</span>
          <VersionStatusTag status={operation?.versionStatus} />
        </Space>
      }
      extra={
        <Space>
          {!readonly && (
            <Button type="primary" loading={saving} onClick={() => void handleSave()}>
              保存
            </Button>
          )}
          <Button
            onClick={async () => {
              const res = await cloneProcessOperation(id);
              if (!isApiSuccess(res)) {
                message.error(getApiErrorMessage(res) || '克隆失败');
                return;
              }
              const data = getApiData<{ operation?: { id?: string } }>(res);
              if (data?.operation?.id) navigate(`/craft/operations/${data.operation.id}`);
            }}
          >
            克隆
          </Button>
          <VersionActions
            status={operation?.versionStatus}
            loading={saving}
            onPublish={async () => {
              const res = await publishProcessOperation(id);
              if (!isApiSuccess(res)) message.error(getApiErrorMessage(res) || '发布失败');
              else {
                message.success('已发布');
                await load();
              }
            }}
            onObsolete={async () => {
              const res = await obsoleteProcessOperation(id);
              if (!isApiSuccess(res)) message.error(getApiErrorMessage(res) || '作废失败');
              else {
                message.success('已作废');
                await load();
              }
            }}
            onRevise={async () => {
              const res = await reviseProcessOperation(id);
              if (!isApiSuccess(res)) {
                message.error(getApiErrorMessage(res) || '升版失败');
                return;
              }
              const data = getApiData<{ operation?: { id?: string } }>(res);
              message.success('已升版');
              if (data?.operation?.id) navigate(`/craft/operations/${data.operation.id}`);
            }}
          />
        </Space>
      }
    >
      <Tabs
        items={[
          {
            key: 'base',
            label: '基本属性',
            children: (
              <Card>
                <Form form={form} layout="vertical" disabled={readonly} style={{ maxWidth: 480 }}>
                  <Form.Item name="name" label="工序名称">
                    <Input placeholder="如 外观目视与缺陷标记" maxLength={128} />
                  </Form.Item>
                  <Form.Item name="category" label="类别">
                    <Select options={OPERATION_CATEGORY_OPTIONS} />
                  </Form.Item>
                  <Form.Item name="standardHours" label="标准工时" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                  <Form.Item name="prepareHours" label="准备工时">
                    <Input />
                  </Form.Item>
                  <Form.Item name="assistHours" label="辅助工时">
                    <Input />
                  </Form.Item>
                  <Form.Item name="defaultWorkstationId" label="目标工位" rules={[{ required: true }]}>
                    <Select allowClear showSearch optionFilterProp="label" options={stations} />
                  </Form.Item>
                  <Form.Item name="kitRequired" label="齐套性" valuePropName="checked">
                    <Switch checkedChildren="齐套" unCheckedChildren="非齐套" />
                  </Form.Item>
                </Form>
                <p style={{ color: '#666' }}>
                  工序完工条件：末端工步完成且强制检验点均合格后方可报完工（执行层规则）。
                </p>
              </Card>
            ),
          },
          {
            key: 'steps',
            label: '工步与 DAG',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size="middle">
                <Card
                  title="工步"
                  extra={
                    !readonly && (
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => navigate(`/craft/operations/${id}/steps/new`)}
                      >
                        新建工步
                      </Button>
                    )
                  }
                >
                  <Table
                    rowKey="clientKey"
                    size="small"
                    pagination={false}
                    dataSource={steps}
                    columns={[
                      { title: '工步号', dataIndex: 'stepNo', width: 100 },
                      {
                        title: '名称',
                        dataIndex: 'name',
                        width: 160,
                        render: (v: string) => v || '—',
                      },
                      {
                        title: '标准工时',
                        dataIndex: 'standardHours',
                        width: 100,
                        render: (v: any) => v ?? '—',
                      },
                      {
                        title: '检验点',
                        dataIndex: 'isInspectionPoint',
                        width: 90,
                        render: (v: boolean) =>
                          v ? <Tag color="orange">是</Tag> : <Tag>否</Tag>,
                      },
                      {
                        title: '强制',
                        dataIndex: 'isMandatoryInspection',
                        width: 80,
                        render: (v: boolean, r: StepRow) =>
                          r.isInspectionPoint ? (v ? <Tag color="red">强制</Tag> : '可选') : '—',
                      },
                      {
                        title: '检验摘要',
                        dataIndex: 'inspectionSpec',
                        ellipsis: true,
                        render: (v: string) => v || '—',
                      },
                      {
                        title: '备注',
                        dataIndex: 'remark',
                        ellipsis: true,
                        render: (v: string) => v || '—',
                      },
                      {
                  title: '操作',
                  width: readonly ? 96 : 170,
                  fixed: 'right' as const,
                  render: (_: any, r: StepRow) => (
                    <Space size={4}>
                      {r.id ? (
                        <Button
                          type="link"
                          size="small"
                          icon={readonly ? <EyeOutlined /> : <EditOutlined />}
                          onClick={() =>
                                  navigate(`/craft/operations/${id}/steps/${r.id}`)
                                }
                              >
                                {readonly ? '查看' : '编辑'}
                              </Button>
                            ) : null}
                            {!readonly && r.id ? (
                        <Button
                          type="link"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                                onClick={() => {
                                  modal.confirm({
                                    title: '确认删除该工步？',
                                    content:
                                      '将同时删除其检验项定义，并从本工序 DAG 中移除相关边。保存工序结构后生效的边关系也会同步。',
                                    okButtonProps: { danger: true },
                                    onOk: async () => {
                                      if (!r.id) return;
                                      const itemsRes = await listInspectionItems({
                                        processStepId: r.id,
                                        pageSize: 200,
                                      });
                                      const items = (parseApiListResponse(itemsRes).data ||
                                        []) as Record<string, any>[];
                                      for (const it of items) {
                                        if (it.id) await deleteInspectionItem(it.id);
                                      }
                                      const delRes = await deleteProcessStep(r.id);
                                      if (!isApiSuccess(delRes)) {
                                        message.error(getApiErrorMessage(delRes, '删除失败'));
                                        return;
                                      }
                                      setSteps((prev) =>
                                        prev.filter((s) => s.clientKey !== r.clientKey),
                                      );
                                      setEdges((prev) =>
                                        prev.filter(
                                          (e) =>
                                            e.fromClientKey !== r.clientKey &&
                                            e.toClientKey !== r.clientKey,
                                        ),
                                      );
                                      message.success('已删除工步');
                                    },
                                  });
                                }}
                              >
                                删除
                              </Button>
                            ) : null}
                          </Space>
                        ),
                      },
                    ]}
                    scroll={{ x: 900 }}
                    locale={{ emptyText: '暂无工步，请点击「新建工步」' }}
                  />
                </Card>
                <Card
                  title="有向边"
                  extra={
                    !readonly && (
                      <Button
                        size="small"
                        onClick={() =>
                          setEdges((prev) => [
                            ...prev,
                            {
                              key: nk('e'),
                              fromClientKey: steps[0]?.clientKey || '',
                              toClientKey: steps[1]?.clientKey || steps[0]?.clientKey || '',
                              edgeType: 'NORMAL',
                            },
                          ])
                        }
                      >
                        添加边
                      </Button>
                    )
                  }
                >
                  <Table
                    rowKey="key"
                    size="small"
                    pagination={false}
                    dataSource={edges}
                    columns={[
                      {
                        title: '从',
                        dataIndex: 'fromClientKey',
                        render: (v: any, r: any) =>
                          readonly ? (
                            stepOptions.find((o) => o.value === v)?.label ?? v
                          ) : (
                            <Select
                              style={{ width: '100%' }}
                              options={stepOptions}
                              value={v}
                              onChange={(val) =>
                                setEdges((prev) =>
                                  prev.map((e) =>
                                    e.key === r.key ? { ...e, fromClientKey: val } : e,
                                  ),
                                )
                              }
                            />
                          ),
                      },
                      {
                        title: '到',
                        dataIndex: 'toClientKey',
                        render: (v: any, r: any) =>
                          readonly ? (
                            stepOptions.find((o) => o.value === v)?.label ?? v
                          ) : (
                            <Select
                              style={{ width: '100%' }}
                              options={stepOptions}
                              value={v}
                              onChange={(val) =>
                                setEdges((prev) =>
                                  prev.map((e) =>
                                    e.key === r.key ? { ...e, toClientKey: val } : e,
                                  ),
                                )
                              }
                            />
                          ),
                      },
                      {
                        title: '边类型',
                        dataIndex: 'edgeType',
                        width: 160,
                        render: (v: any, r: any) =>
                          readonly ? (
                            DAG_EDGE_TYPE_OPTIONS.find((o) => o.value === v)?.label ?? v
                          ) : (
                            <Select
                              style={{ width: '100%' }}
                              options={DAG_EDGE_TYPE_OPTIONS}
                              value={v}
                              onChange={(val) =>
                                setEdges((prev) =>
                                  prev.map((e) =>
                                    e.key === r.key ? { ...e, edgeType: val } : e,
                                  ),
                                )
                              }
                            />
                          ),
                      },
                      !readonly
                        ? {
                      title: '操作',
                      width: 100,
                      render: (_: any, r: any) => (
                        <Button
                          type="link"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                                onClick={() =>
                                  setEdges((prev) => prev.filter((e) => e.key !== r.key))
                                }
                              >
                                删除
                              </Button>
                            ),
                          }
                        : {},
                    ].filter((c: any) => c.title) as any}
                  />
                </Card>
                <DagPreview
                  nodes={steps.map((s) => ({
                    id: s.clientKey,
                    label: s.name ? `${s.stepNo} ${s.name}` : s.stepNo,
                  }))}
                  edges={edges.map((e) => ({
                    fromId: e.fromClientKey,
                    toId: e.toClientKey,
                    edgeType: e.edgeType,
                  }))}
                />
              </Space>
            ),
          },
          {
            key: 'mats',
            label: `物料挂载 (${materials.length})`,
            children: (
              <Card
                extra={
                  <Space>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      协作性由物料标签定义，此处不重复设置
                    </Typography.Text>
                    {!readonly && (
                      <Button
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() =>
                          setMaterials((prev) => [
                            ...prev,
                            { key: nk('m'), materialId: '', quantity: 1 },
                          ])
                        }
                      >
                        添加物料
                      </Button>
                    )}
                  </Space>
                }
              >
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={materials}
                  columns={[
                    {
                      title: '物料（零件 / 部件）',
                      dataIndex: 'materialId',
                      render: (v: any, r: MatRow) =>
                        readonly ? (
                          <Space size={4}>
                            <Typography.Text code>{r.material?.materialNo ?? v}</Typography.Text>
                            <span>{r.material?.name ?? ''}</span>
                          </Space>
                        ) : (
                          <MaterialPicker
                            value={v || undefined}
                            fallbackLabel={r.material?.materialNo ?? undefined}
                            onChange={(val, opt) =>
                              setMaterials((prev) =>
                                prev.map((m) =>
                                  m.key === r.key
                                    ? {
                                        ...m,
                                        materialId: val ?? '',
                                        unit: m.unit ?? opt?.unit ?? '件',
                                        material: opt
                                          ? {
                                              materialNo: opt.materialNo,
                                              name: opt.name,
                                              unit: opt.unit,
                                              role: opt.role,
                                              tags: opt.tags,
                                            }
                                          : null,
                                        tags: opt?.tags ?? [],
                                      }
                                    : m,
                                ),
                              )
                            }
                          />
                        ),
                    },
                    {
                      title: '类型',
                      dataIndex: 'tags',
                      width: 130,
                      render: (_: any, r: MatRow) => {
                        const role = (r.tags ?? []).find((t) => t.tagCode?.startsWith('ROLE_'));
                        const label =
                          role?.tagCode === 'ROLE_ROOT'
                            ? '维修主体'
                            : role?.tagCode === 'ROLE_ASSEMBLY'
                              ? '部件'
                              : role?.tagCode === 'ROLE_PART'
                                ? '零件'
                                : '—';
                        return (
                          <Space size={4} wrap>
                            <Tag color={label === '部件' ? 'geekblue' : 'cyan'}>{label}</Tag>
                            {(r.tags ?? [])
                              .filter((t) => t.tagCode === 'SRC_COLLAB')
                              .map((t) => (
                                <Tag key={t.tagCode} color="purple">
                                  {t.tagName}
                                </Tag>
                              ))}
                          </Space>
                        );
                      },
                    },
                    {
                      title: '数量',
                      dataIndex: 'quantity',
                      width: 100,
                      render: (v: any, r: any) =>
                        readonly ? (
                          v
                        ) : (
                          <InputNumber
                            min={0}
                            value={v}
                            onChange={(val) =>
                              setMaterials((prev) =>
                                prev.map((m) =>
                                  m.key === r.key ? { ...m, quantity: Number(val) || 0 } : m,
                                ),
                              )
                            }
                          />
                        ),
                    },
                    {
                      title: '单位',
                      dataIndex: 'unit',
                      width: 80,
                      render: (v: any) => v || '—',
                    },
                    {
                      title: '齐套校验',
                      dataIndex: 'kitCheck',
                      width: 90,
                      render: (v: any, r: any) => (
                        <Switch
                          size="small"
                          disabled={readonly}
                          checked={!!v}
                          onChange={(c) =>
                            setMaterials((prev) =>
                              prev.map((m) => (m.key === r.key ? { ...m, kitCheck: c } : m)),
                            )
                          }
                        />
                      ),
                    },
                    {
                      title: 'BOM 位置',
                      dataIndex: 'bomPath',
                      width: 240,
                      render: (_: any, r: MatRow) => {
                        if (r.matchState === 'BOM_UNKNOWN') {
                          return <Typography.Text type="secondary">未关联 BOM</Typography.Text>;
                        }
                        if (r.matchState === 'NOT_IN_BOM') {
                          return <Typography.Text type="warning">不在本方案 BOM 中</Typography.Text>;
                        }
                        return (
                          <Typography.Text>{`${r.bomItemNo ?? ''} ${r.bomPath ?? ''}`.trim()}</Typography.Text>
                        );
                      },
                    },
                    !readonly
                      ? {
                      title: '操作',
                      width: 100,
                      render: (_: any, r: any) => (
                        <Button
                          type="link"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                              onClick={() =>
                                setMaterials((prev) => prev.filter((m) => m.key !== r.key))
                              }
                            >
                              删除
                            </Button>
                          ),
                        }
                      : {},
                  ].filter((c: any) => c.title) as any}
                />
              </Card>
            ),
          },
          {
            key: 'refs',
            label: `被 BOP 引用 (${refs.length})`,
            children: (
              <Card>
                <Table<Record<string, any>>
                  rowKey="bopSchemeId"
                  size="small"
                  loading={loading}
                  dataSource={refs}
                  pagination={false}
                  locale={{ emptyText: '还没有维修方案引用本工序' }}
                  columns={[
                    {
                      title: 'BOP 方案',
                      dataIndex: 'name',
                      ellipsis: true,
                      render: (_, r) => {
                        const methodLabel =
                          REPAIR_METHOD_OPTIONS.find((o) => o.value === r.repairMethod)?.label ??
                          r.repairMethod ??
                          '';
                        const fallback = `${r.productModel ?? ''} ${methodLabel} v${r.version ?? 1}`.trim();
                        return (
                          <Space size={6}>
                            <Link to={`/craft/bop/${r.bopSchemeId}/edit`}>
                              {r.name || fallback || r.bopSchemeId}
                            </Link>
                            <VersionStatusTag status={r.versionStatus} />
                          </Space>
                        );
                      },
                    },
                    {
                      title: '机型',
                      dataIndex: 'productModel',
                      width: 120,
                      render: (v) => v || '—',
                    },
                    {
                      title: '修理方式',
                      dataIndex: 'repairMethod',
                      width: 110,
                      render: (v) =>
                        REPAIR_METHOD_OPTIONS.find((o) => o.value === v)?.label ?? v ?? '—',
                    },
                    {
                      title: '版本',
                      dataIndex: 'version',
                      width: 80,
                      render: (v) => `v${v ?? 1}`,
                    },
                    {
                      title: '节点',
                      dataIndex: 'nodeNos',
                      width: 140,
                      render: (v: string[]) => (v?.length ? v.join('、') : '—'),
                    },
                  ]}
                />
              </Card>
            ),
          },
        ]}
      />
    </PageContainer>
  );
}
