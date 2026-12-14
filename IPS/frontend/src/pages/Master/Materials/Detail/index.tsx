/**
 * 物料详情 /master/materials/:id
 *
 * Tabs：基本信息 / 标签 / 版本族 / 替代关系 / 被引用。
 * 替代关系的新增/删除在此页完成（等效互换双向、单向升级、临时替代带有效期）。
 */
import {
  ArrowLeftOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  Button,
  Card,
  DatePicker,
  Descriptions,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import FixHeaderPage from '@/components/FixHeaderPage';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { MaterialPicker } from '@/components/material/MaterialPicker';
import { MaterialEditDrawer } from '@/components/material/MaterialEditDrawer';
import { TagBadges } from '@/components/material/TagBadges';
import {
  createMaterialSubstitution,
  deleteMaterialSubstitution,
  getMaterialDetail,
} from '@/services/materials';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { MATERIAL_ROLE_LABEL } from '../schema';

const RELATION_LABEL: Record<string, string> = {
  EQUIVALENT: '等效互换',
  UPGRADE: '新版替旧',
  TEMPORARY: '临时替代',
};

export default function MaterialDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<Record<string, any> | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [subForm] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMaterialDetail(id);
      const data = getApiData<Record<string, any>>(res);
      setDetail(data ?? null);
    } catch (e) {
      message.error(getApiErrorMessage(e, '加载物料失败'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const material = detail?.material ?? null;
  const series = detail?.series ?? null;
  const substitutions = useMemo(
    () => (detail?.substitutions ?? []) as Record<string, any>[],
    [detail],
  );
  const references = detail?.references ?? { bomNodes: [], operations: [] };

  const submitSubstitution = async () => {
    const values = await subForm.validateFields();
    setSubmitting(true);
    try {
      await createMaterialSubstitution({
        fromMaterialId: values.fromMaterialId,
        toMaterialId: values.toMaterialId,
        relationType: values.relationType,
        scopeModel: values.scopeModel ?? null,
        scopeBatch: values.scopeBatch ?? null,
        effectiveFrom: values.effectiveFrom ? values.effectiveFrom.toISOString() : null,
        effectiveTo: values.effectiveTo ? values.effectiveTo.toISOString() : null,
        approvalNo: values.approvalNo ?? null,
        remark: values.remark ?? null,
      });
      message.success('替代关系已创建');
      setSubOpen(false);
      subForm.resetFields();
      await load();
    } catch (e) {
      message.error(getApiErrorMessage(e, '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const removeSubstitution = (row: Record<string, any>) => {
    modal.confirm({
      title: '删除该替代关系？',
      content: `${row.fromMaterialNo ?? ''} → ${row.toMaterialNo ?? ''}（${
        RELATION_LABEL[row.relationType] ?? row.relationType
      }）`,
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMaterialSubstitution(row.id);
          message.success('已删除');
          await load();
        } catch (e) {
          message.error(getApiErrorMessage(e, '删除失败'));
        }
      },
    });
  };

  return (
    <FixHeaderPage
      title={
        <PageContainerTitleWithBack
          title={`物料 · ${material?.materialNo ?? ''} ${material?.name ?? ''}`}
          backTo="/master/materials"
        />
      }
      subTitle={
        material ? (
          <Space>
            <Tag color={material.role === 'ROOT' ? 'blue' : material.role === 'ASSEMBLY' ? 'geekblue' : 'cyan'}>
              {MATERIAL_ROLE_LABEL[material.role] ?? material.role}
            </Tag>
            <TagBadges tags={material.tags} max={6} />
            {material.enabled === false ? <Tag color="red">停用</Tag> : <Tag color="green">启用</Tag>}
          </Space>
        ) : null
      }
      extra={
        <Space>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/master/materials')}>
            返回列表
          </Button>
          <Button type="primary" icon={<EditOutlined />} onClick={() => setEditOpen(true)}>
            编辑物料
          </Button>
        </Space>
      }
    >
      <Tabs
        style={{ padding: '0 16px' }}
        items={[
          {
            key: 'basic',
            label: '基本信息',
            children: (
              <Card loading={loading}>
                <Descriptions column={3} size="small" bordered>
                  <Descriptions.Item label="物料编码">{material?.materialNo ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="名称">{material?.name ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="结构角色">
                    {MATERIAL_ROLE_LABEL[material?.role] ?? material?.role ?? '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="规格">{material?.spec ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="型号/图号">{material?.modelNo ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="计量单位">{material?.unit ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="行业统一编码">
                    {material?.industryCode ?? '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="生产单位">
                    {material?.manufacturer ?? '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="默认货位">{material?.binCode ?? '—'}</Descriptions.Item>
                  <Descriptions.Item label="独立修理项">
                    {material?.independentRepair ? '是' : '否'}
                  </Descriptions.Item>
                  <Descriptions.Item label="委外属性">
                    {material?.outsourceType || '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="默认委外方">
                    {material?.outsourceParty || '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="大件判定">
                    {material?.isLarge ? '大件' : '非大件'}
                  </Descriptions.Item>
                  <Descriptions.Item label="协作件">
                    {material?.isCollaboration ? '是（协作/委外）' : '否'}
                  </Descriptions.Item>
                  <Descriptions.Item label="兼容列 nodeType">
                    <Typography.Text type="secondary">{material?.nodeType ?? '—'}</Typography.Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="备注" span={3}>
                    {material?.remark || '—'}
                  </Descriptions.Item>
                </Descriptions>
              </Card>
            ),
          },
          {
            key: 'tags',
            label: '标签',
            children: (
              <Card loading={loading}>
                <Space direction="vertical" size={12} style={{ width: '100%' }}>
                  <TagBadges tags={material?.tags ?? []} max={99} />
                  <Typography.Text type="secondary">
                    标签编码：{material?.tagCodes || '—'}；结构角色必选 1 个，尺寸/来源组内互斥，
                    关键性与管理属性可多选。
                  </Typography.Text>
                </Space>
              </Card>
            ),
          },
          {
            key: 'series',
            label: '版本族',
            children: (
              <Card loading={loading}>
                {series ? (
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <Descriptions column={3} size="small">
                      <Descriptions.Item label="族编码">{series.seriesCode}</Descriptions.Item>
                      <Descriptions.Item label="族名称">{series.seriesName ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="基础件号">{series.baseNo ?? '—'}</Descriptions.Item>
                    </Descriptions>
                    <Table<Record<string, any>>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={(series as any).members ?? []}
                      columns={[
                        { title: '物料编码', dataIndex: 'materialNo' },
                        { title: '名称', dataIndex: 'name' },
                        { title: '型号', dataIndex: 'modelNo' },
                        { title: '单位', dataIndex: 'unit' },
                        {
                          title: '状态',
                          dataIndex: 'enabled',
                          render: (v: any) => (v === false ? <Tag color="red">停用</Tag> : <Tag>启用</Tag>),
                        },
                      ]}
                    />
                  </Space>
                ) : (
                  <Typography.Text type="secondary">
                    该物料未归入物料族。在「编辑物料」中选择所属物料族，即可把同件的不同年份型号归到一起。
                  </Typography.Text>
                )}
              </Card>
            ),
          },
          {
            key: 'substitutions',
            label: `替代关系 (${substitutions.length})`,
            children: (
              <Card
                loading={loading}
                extra={
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => {
                      subForm.resetFields();
                      subForm.setFieldsValue({
                        relationType: 'EQUIVALENT',
                        fromMaterialId: material?.id,
                      });
                      setSubOpen(true);
                    }}
                  >
                    新建替代关系
                  </Button>
                }
              >
                <Table<Record<string, any>>
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={substitutions}
                  columns={[
                    {
                      title: '原物料',
                      dataIndex: 'fromMaterialNo',
                      render: (_, r) => (
                        <Space size={4}>
                          <Link to={`/master/materials/${r.fromMaterialId}`}>{r.fromMaterialNo}</Link>
                          <Typography.Text type="secondary">{r.fromMaterialName}</Typography.Text>
                        </Space>
                      ),
                    },
                    {
                      title: '替代物料',
                      dataIndex: 'toMaterialNo',
                      render: (_, r) => (
                        <Space size={4}>
                          <Link to={`/master/materials/${r.toMaterialId}`}>{r.toMaterialNo}</Link>
                          <Typography.Text type="secondary">{r.toMaterialName}</Typography.Text>
                        </Space>
                      ),
                    },
                    {
                      title: '类型',
                      dataIndex: 'relationType',
                      width: 120,
                      render: (v: string) => (
                        <Tag color={v === 'EQUIVALENT' ? 'green' : v === 'UPGRADE' ? 'blue' : 'orange'}>
                          {RELATION_LABEL[v] ?? v}
                          {v === 'EQUIVALENT' ? '（双向）' : '（单向）'}
                        </Tag>
                      ),
                    },
                    { title: '适用机型', dataIndex: 'scopeModel', width: 110, render: (v) => v || '全部' },
                    { title: '适用批架次', dataIndex: 'scopeBatch', width: 110, render: (v) => v || '—' },
                    {
                      title: '有效期',
                      width: 200,
                      render: (_, r) =>
                        r.effectiveFrom || r.effectiveTo
                          ? `${r.effectiveFrom ? dayjs(r.effectiveFrom).format('YYYY-MM-DD') : '—'} ~ ${
                              r.effectiveTo ? dayjs(r.effectiveTo).format('YYYY-MM-DD') : '—'
                            }`
                          : '长期',
                    },
                    { title: '依据/审批', dataIndex: 'approvalNo', width: 140, render: (v) => v || '—' },
                    {
                      title: '操作',
                      width: 80,
                      render: (_, r) => (
                        <Button
                          type="link"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() => removeSubstitution(r)}
                        >
                          删除
                        </Button>
                      ),
                    },
                  ]}
                />
              </Card>
            ),
          },
          {
            key: 'refs',
            label: `被引用 (BOM ${references.bomNodes.length} · 工序 ${references.operations.length})`,
            children: (
              <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Card title="BOM 中被引用" loading={loading} size="small">
                  <Table<Record<string, any>>
                    rowKey="bomNodeId"
                    size="small"
                    pagination={false}
                    dataSource={references.bomNodes}
                    columns={[
                      {
                        title: 'BOM 方案',
                        dataIndex: 'schemeName',
                        render: (_, r) => (
                          <Space size={4}>
                            <Link to={`/craft/bom/${r.bomSchemeId}/edit`}>
                              {r.bomNo || r.schemeName || r.bomSchemeId}
                            </Link>
                            <Typography.Text type="secondary">{r.productModel}</Typography.Text>
                            {r.versionStatus !== 'PUBLISHED' ? <Tag>{r.versionStatus}</Tag> : null}
                          </Space>
                        ),
                      },
                      { title: '项号', dataIndex: 'itemNo', width: 90, render: (v) => v || '—' },
                      {
                        title: '位置',
                        dataIndex: 'pathLabel',
                        ellipsis: true,
                        render: (v) => v || '—',
                      },
                      {
                        title: '用量',
                        dataIndex: 'quantity',
                        width: 80,
                        render: (v) => (v == null ? '—' : v),
                      },
                    ]}
                  />
                </Card>
                <Card title="工序中被引用" loading={loading} size="small">
                  <Table<Record<string, any>>
                    rowKey="operationMaterialId"
                    size="small"
                    pagination={false}
                    dataSource={references.operations}
                    columns={[
                      {
                        title: '工序',
                        dataIndex: 'operationNo',
                        render: (_, r) => (
                          <Link to={`/craft/operations/${r.operationId}`}>
                            {r.operationNo} {r.operationName ?? ''}
                          </Link>
                        ),
                      },
                      {
                        title: '用量',
                        dataIndex: 'quantity',
                        width: 100,
                        render: (v) => (v == null ? '—' : v),
                      },
                    ]}
                  />
                </Card>
              </Space>
            ),
          },
        ]}
      />

      <MaterialEditDrawer
        open={editOpen}
        record={material}
        onClose={() => setEditOpen(false)}
        onSaved={() => void load()}
      />

      <Modal
        title="新建替代 / 互换关系"
        open={subOpen}
        onCancel={() => setSubOpen(false)}
        onOk={() => void submitSubstitution()}
        confirmLoading={submitting}
        destroyOnHidden
        width={640}
      >
        <Form form={subForm} layout="vertical">
          <Form.Item
            name="fromMaterialId"
            label="原物料"
            rules={[{ required: true, message: '请选择原物料' }]}
          >
            <MaterialPicker placeholder="搜索原物料" />
          </Form.Item>
          <Form.Item
            name="toMaterialId"
            label="替代物料"
            rules={[{ required: true, message: '请选择替代物料' }]}
          >
            <MaterialPicker placeholder="搜索替代物料" />
          </Form.Item>
          <Form.Item name="relationType" label="关系类型" rules={[{ required: true }]}>
            <Select
              options={[
                { label: '等效互换（双向）', value: 'EQUIVALENT' },
                { label: '新版替旧（单向）', value: 'UPGRADE' },
                { label: '临时替代（单向，需有效期）', value: 'TEMPORARY' },
              ]}
            />
          </Form.Item>
          <Space size={16} style={{ width: '100%' }}>
            <Form.Item name="scopeModel" label="适用机型" style={{ width: 260 }}>
              <Input placeholder="如 A320，可空=全部" />
            </Form.Item>
            <Form.Item name="scopeBatch" label="适用批架次" style={{ width: 260 }}>
              <Input placeholder="可空" />
            </Form.Item>
          </Space>
          <Space size={16} style={{ width: '100%' }}>
            <Form.Item name="effectiveFrom" label="生效日期" style={{ width: 260 }}>
              <DatePicker style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="effectiveTo" label="失效日期" style={{ width: 260 }}>
              <DatePicker style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Form.Item name="approvalNo" label="依据 / 审批文号">
            <Input />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </FixHeaderPage>
  );
}
