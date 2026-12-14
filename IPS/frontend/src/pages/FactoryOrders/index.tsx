/**
 * 工厂令号（计划排产 → 工厂令号）
 *
 * - 列表：支持关键字（编号/名称/型号/履历本）与来源（MES/PCS/手工创建）筛选；
 * - 手工创建：编号按「前缀 + YYYYMM + 2 位流水」自动带出（可改），来源记为「手工创建」；
 * - 编辑：可改名称/型号/架次参考/质量履历本（文件上传）/扩展信息（JSON）；
 * - 质量履历本 = 文件（PDF/图片/Word/Excel，≤20MB），上传 EADAF 对象存储；historyBookNo 仅保留旧数据/同步兼容；
 * - 来源由写入途径决定：MES/PCS 同步接口 → MES/PCS；页面创建 → 手工创建；
 * - 扩展信息按可变 JSON 展示（不同厂家字段不同）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { PageContainer } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { message } from '@/utils/antdAppApis';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { HistoryBookCell, HistoryBookField } from '@/components/FactoryOrderHistoryBook';
import {
  createFactoryOrderAdmin,
  deleteFactoryOrderAdmin,
  listFactoryOrdersAdmin,
  updateFactoryOrderAdmin,
  type FactoryOrderRow,
  type FactoryOrderSource,
} from '@/services/factoryOrders';
import {
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  normalizePrefix,
  type AppSettings,
} from '@/services/appSettings';
import './index.scss';

const { Text } = Typography;

const SOURCE_OPTIONS: Array<{ value: FactoryOrderSource; label: string; color: string }> = [
  { value: 'MES', label: 'MES', color: 'geekblue' },
  { value: 'PCS', label: 'PCS', color: 'purple' },
  { value: 'MANUAL', label: '手工创建', color: 'default' },
];

const PAGE_SIZE = 20;

function sourceMeta(source: FactoryOrderSource) {
  return SOURCE_OPTIONS.find((item) => item.value === source) ?? SOURCE_OPTIONS[2];
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = dayjs(value);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm') : String(value);
}

function extSummary(extInfo: string): string {
  const raw = (extInfo ?? '').trim();
  if (!raw) return '';
  try {
    const obj = JSON.parse(raw) as unknown;
    if (obj && typeof obj === 'object') {
      const keys = Object.keys(obj as Record<string, unknown>);
      return keys.length ? `JSON · ${keys.slice(0, 3).join('、')}${keys.length > 3 ? ' …' : ''}` : 'JSON · {}';
    }
    return `JSON · ${String(obj)}`;
  } catch {
    return raw.slice(0, 40);
  }
}

function extPretty(extInfo: string): string {
  const raw = (extInfo ?? '').trim();
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export default function FactoryOrdersPage() {
  const [rows, setRows] = useState<FactoryOrderRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [sourceFilter, setSourceFilter] = useState<FactoryOrderSource | ''>('');
  const [loading, setLoading] = useState(false);

  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<FactoryOrderRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const [extOpen, setExtOpen] = useState(false);
  const [extViewing, setExtViewing] = useState<FactoryOrderRow | null>(null);

  const [guideOpen, setGuideOpen] = useState(false);

  const load = useCallback(
    async (nextPage = page, nextKeyword = keyword, nextSource = sourceFilter) => {
      setLoading(true);
      try {
        const res = await listFactoryOrdersAdmin({
          page: nextPage,
          pageSize: PAGE_SIZE,
          keyword: nextKeyword.trim() || undefined,
          source: nextSource || undefined,
        });
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '工厂令号加载失败'));
          return;
        }
        const data = getApiData<{ items: FactoryOrderRow[]; total: number }>(res);
        setRows(data?.items ?? []);
        setTotal(data?.total ?? 0);
        setPage(nextPage);
      } finally {
        setLoading(false);
      }
    },
    [page, keyword, sourceFilter],
  );

  useEffect(() => {
    void load(1, '', '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void getAppSettings().then((res) => {
      if (!isApiSuccess(res)) return;
      const data = getApiData<AppSettings>(res);
      if (data) setAppSettings(data);
    });
  }, []);

  const factoryPrefix = normalizePrefix(
    appSettings.factoryOrderNoPrefix,
    DEFAULT_APP_SETTINGS.factoryOrderNoPrefix,
  );

  const suggestFactoryOrderNo = useCallback(
    async (): Promise<string> => {
      const base = `${factoryPrefix}${dayjs().format('YYYYMM')}-`;
      try {
        const res = await listFactoryOrdersAdmin({ page: 1, pageSize: 200 });
        const items = isApiSuccess(res) ? getApiData<{ items: FactoryOrderRow[] }>(res)?.items ?? [] : [];
        const seqs = items
          .map((item) => item.factoryOrderNo)
          .filter((no) => no.startsWith(base))
          .map((no) => Number.parseInt(no.slice(base.length), 10))
          .filter((n) => Number.isFinite(n));
        const next = (seqs.length ? Math.max(...seqs) : 0) + 1;
        return `${base}${String(next).padStart(2, '0')}`;
      } catch {
        return `${base}01`;
      }
    },
    [factoryPrefix],
  );

  const openCreate = async () => {
    setEditing(null);
    form.resetFields();
    setEditOpen(true);
    const suggested = await suggestFactoryOrderNo();
    form.setFieldsValue({ factoryOrderNo: suggested });
  };

  const openEdit = (row: FactoryOrderRow) => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      factoryOrderNo: row.factoryOrderNo,
      name: row.name || undefined,
      model: row.model || undefined,
      historyBookObjectId: row.historyBookObjectId || undefined,
      historyBookFileName: row.historyBookFileName || undefined,
      aircraftRef: row.aircraftRef || undefined,
      extInfo: extPretty(row.extInfo) || undefined,
    });
    setEditOpen(true);
  };

  const submitForm = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        factoryOrderNo: String(values.factoryOrderNo ?? '').trim(),
        name: values.name ? String(values.name).trim() : '',
        model: values.model ? String(values.model).trim() : '',
        // 质量履历本：文件 objectId/文件名（清空时传空串以解除旧文件）；historyBookNo 旧编号不在页面修改，保留原值
        historyBookObjectId: values.historyBookObjectId ? String(values.historyBookObjectId).trim() : '',
        historyBookFileName: values.historyBookFileName ? String(values.historyBookFileName).trim() : '',
        aircraftRef: values.aircraftRef ? String(values.aircraftRef).trim() : '',
        extInfo: values.extInfo ? String(values.extInfo).trim() : '',
      };
      const res = editing
        ? await updateFactoryOrderAdmin(editing.id, body)
        : await createFactoryOrderAdmin(body);
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, editing ? '保存失败' : '创建失败'));
        return;
      }
      message.success(editing ? '工厂令号已保存' : '工厂令号已创建');
      setEditOpen(false);
      setEditing(null);
      await load(editing ? page : 1);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row: FactoryOrderRow) => {
    const res = await deleteFactoryOrderAdmin(row.id);
    if (!isApiSuccess(res)) {
      message.error(getApiErrorMessage(res, '删除失败'));
      return;
    }
    message.success('已删除');
    await load(rows.length === 1 && page > 1 ? page - 1 : page);
  };

  const columns = useMemo(
    () => [
      {
        title: '工厂令号',
        dataIndex: 'factoryOrderNo',
        width: 180,
        render: (value: string) => <span className="fo-no">{value}</span>,
      },
      { title: '名称', dataIndex: 'name', ellipsis: true, width: 190, render: (v: string) => v || '—' },
      {
        title: (
          <Tooltip title="机型/装备型号（如 A320、B737NG）；投产匹配以产品型号 + 方案适用型号为准">
            <span>型号</span>
          </Tooltip>
        ),
        dataIndex: 'model',
        width: 110,
        render: (v: string) => v || '—',
      },
      {
        title: (
          <Tooltip title="本批任务对应的具体飞机/架次标识（如 A320-B-6055 或 B-6088）；不参与 BOP 匹配/排产">
            <span>架次 / 飞机参考</span>
          </Tooltip>
        ),
        dataIndex: 'aircraftRef',
        width: 150,
        render: (v: string) => v || '—',
      },
      {
        title: (
          <Tooltip title="上传的质量履历本文件（PDF/图片/Word/Excel）；旧数据显示履历本编号">
            <span>质量履历本</span>
          </Tooltip>
        ),
        dataIndex: 'historyBookFileName',
        width: 190,
        render: (_: unknown, row: FactoryOrderRow) => (
          <HistoryBookCell
            objectId={row.historyBookObjectId}
            fileName={row.historyBookFileName}
            legacyNo={row.historyBookNo}
          />
        ),
      },
      {
        title: '来源',
        dataIndex: 'source',
        width: 110,
        render: (value: FactoryOrderSource) => {
          const meta = sourceMeta(value);
          return (
            <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
              {meta.label}
            </Tag>
          );
        },
      },
      {
        title: '同步 / 更新时间',
        width: 160,
        render: (_: unknown, row: FactoryOrderRow) =>
          row.source === 'MANUAL' ? (
            <span>
              {formatTime(row.updatedAt ?? row.createdAt)}
              <div className="fo-sub">手工维护</div>
            </span>
          ) : (
            <span>
              {formatTime(row.syncedAt)}
              <div className="fo-sub">接口同步</div>
            </span>
          ),
      },
      {
        title: '扩展信息',
        dataIndex: 'extInfo',
        width: 180,
        render: (value: string, row: FactoryOrderRow) => {
          const raw = (value ?? '').trim();
          if (!raw) return '—';
          return (
            <Tooltip title={extPretty(raw)}>
              <span className="fo-ext">
                <span className="fo-ext__text">{extSummary(raw)}</span>
                <Button
                  type="link"
                  size="small"
                  icon={<EyeOutlined />}
                  style={{ padding: 0 }}
                  onClick={() => {
                    setExtViewing(row);
                    setExtOpen(true);
                  }}
                >
                  查看
                </Button>
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: '操作',
        width: 130,
        fixed: 'right' as const,
        render: (_: unknown, row: FactoryOrderRow) => (
          <Space size={4}>
            <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
              编辑
            </Button>
            <Popconfirm
              title="删除该工厂令号？"
              description="已被车间令号引用的不能删除；接口同步的下次同步会重新出现。"
              okText="删除"
              cancelText="取消"
              onConfirm={() => void remove(row)}
            >
              <Button type="link" size="small" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page, rows],
  );

  const syncBase = typeof window !== 'undefined' ? window.location.origin : '';
  const syncExample = `{
  "items": [
    {
      "factoryOrderNo": "FO-202612-01",
      "name": "2026年12月 A320 起落架大修批次",
      "model": "A320",
      "historyBookNo": "HB-2026-001",
      "aircraftRef": "A320-B-6055",
      "extInfo": { "mesNo": "M-0001", "line": "L2", "vendor": "某修理厂" }
    }
  ]
}`;

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Card
        title="工厂令号"
        extra={
          <Space>
            <Button icon={<ApiOutlined />} onClick={() => setGuideOpen(true)}>
              接口说明
            </Button>
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
              刷新
            </Button>
            <Button
              type="primary"
              className="btn-gradient-primary"
              icon={<PlusOutlined />}
              onClick={() => void openCreate()}
            >
              新建工厂令号
            </Button>
          </Space>
        }
      >
        <div className="fo-filters">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索工厂令号 / 名称 / 型号 / 质量履历本"
            style={{ width: 340 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={() => void load(1, keyword, sourceFilter)}
          />
          <Select
            allowClear
            placeholder="来源：全部"
            style={{ width: 160 }}
            value={sourceFilter || undefined}
            options={SOURCE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) => {
              const next = (value ?? '') as FactoryOrderSource | '';
              setSourceFilter(next);
              void load(1, keyword, next);
            }}
          />
          <Button type="primary" onClick={() => void load(1, keyword, sourceFilter)}>
            查询
          </Button>
          <Button
            onClick={() => {
              setKeyword('');
              setSourceFilter('');
              void load(1, '', '');
            }}
          >
            重置
          </Button>
          <Text type="secondary" className="fo-count">
            共 {total} 条 · MES / PCS 通过接口同步，其余为手工创建
          </Text>
        </div>

        <Table<FactoryOrderRow>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1360 }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage) => void load(nextPage, keyword, sourceFilter),
          }}
        />
      </Card>

      <Modal
        title={editing ? '编辑工厂令号' : '新建工厂令号'}
        open={editOpen}
        confirmLoading={saving}
        destroyOnHidden
        width={620}
        onCancel={() => {
          setEditOpen(false);
          setEditing(null);
        }}
        onOk={() => void submitForm()}
        okText={editing ? '保存' : '创建'}
      >
        <Form form={form} layout="vertical">
          
          <div className="fo-form-grid">
            <Form.Item
              name="factoryOrderNo"
              label="工厂令号编号"
              rules={[{ required: true, message: '请输入工厂令号编号' }]}
              extra={`唯一编号；规则：前缀 + YYYYMM + “-” + 2 位流水（当前前缀 ${factoryPrefix}）；MES/PCS 同步按该编号 upsert`}
            >
              <Input placeholder="如 FO-202612-01" maxLength={64} />
            </Form.Item>
            <Form.Item
              name="name"
              label="名称"
              extra="任务/批次名称，便于列表识别；如 2026年12月 A320 起落架大修批次"
            >
              <Input placeholder="如 2026年12月 A320 起落架大修批次" maxLength={128} />
            </Form.Item>
            <Form.Item
              name="model"
              label="型号"
              extra="机型/装备型号（如 A320、B737NG）；建议与所选产品的装备型号一致——投产匹配以产品型号 + 方案适用型号为准"
            >
              <Input placeholder="如 A320 / B737NG" maxLength={64} />
            </Form.Item>
            <Form.Item
              name="aircraftRef"
              label="架次 / 飞机参考"
              extra="本批任务对应的具体飞机/架次标识（如 A320-B-6055 或 B-6088）；同一型号可对应多个架次；不参与 BOP 匹配/排产"
            >
              <Input placeholder="如 A320-B-6055" maxLength={64} />
            </Form.Item>
            <HistoryBookField form={form} legacyNo={editing?.historyBookNo} />
            <Form.Item
              name="extInfo"
              label="扩展信息（JSON，可选）"
              className="fo-col-full"
              rules={[
                {
                  validator: async (_rule, value) => {
                    const text = String(value ?? '').trim();
                    if (!text) return;
                    try {
                      JSON.parse(text);
                    } catch {
                      throw new Error('扩展信息必须是合法 JSON，例如 {"mesNo":"M-0001","line":"L2"}');
                    }
                  },
                },
              ]}
              extra={'外部系统（MES/PCS 等）的扩展字段，按 JSON 保存；如 {"mesNo":"M-0001","line":"L2"}'}
            >
              <Input.TextArea
                rows={4}
                placeholder={'可选，例如：\n{\n  "mesNo": "M-0001",\n  "line": "L2"\n}'}
                style={{ fontFamily: "'Cascadia Mono', Consolas, monospace", fontSize: 12 }}
              />
            </Form.Item>
          </div>
          {editing ? (
            <div className="fo-source-line">
              来源：
              <Tag color={sourceMeta(editing.source).color}>{sourceMeta(editing.source).label}</Tag>
              <Text type="secondary">来源由数据写入途径决定，页面内不可修改</Text>
            </div>
          ) : (
            <div className="fo-source-line">
              来源：<Tag>手工创建</Tag>
              <Text type="secondary">MES / PCS 同步的工厂令号请走同步接口</Text>
            </div>
          )}
        </Form>
      </Modal>

      <Modal
        title="扩展信息"
        open={extOpen}
        footer={null}
        width={640}
        onCancel={() => setExtOpen(false)}
      >
        {extViewing ? (
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Text type="secondary">
              {extViewing.factoryOrderNo}
              {extViewing.model ? ` · ${extViewing.model}` : ''} · 来源 {sourceMeta(extViewing.source).label}
            </Text>
            <pre className="fo-json">{extPretty(extViewing.extInfo) || '（空）'}</pre>
          </Space>
        ) : null}
      </Modal>

      <Modal
        title="工厂令号同步接口说明"
        open={guideOpen}
        footer={null}
        width={720}
        onCancel={() => setGuideOpen(false)}
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message="来源由调用接口决定：MES 同步 → 来源 MES；PCS 同步 → 来源 PCS；页面新建 → 手工创建。"
          />
          <div>
            <div className="fo-guide-title">接口地址</div>
            <div className="fo-guide-row">
              <Tag color="geekblue">MES</Tag>
              <code>POST {syncBase}/api/ips/factory-orders/sync/mes</code>
            </div>
            <div className="fo-guide-row">
              <Tag color="purple">PCS</Tag>
              <code>POST {syncBase}/api/ips/factory-orders/sync/pcs</code>
            </div>
            <div className="fo-guide-note">
              地址按当前页面来源显示；本机联调请直接指向 BFF（如 <code>http://localhost:6081</code>），部署后为对外访问地址。
              <br />
              请求头：<code>Content-Type: application/json</code>；
              <code>x-sync-token: &lt;服务端 IPS_SYNC_TOKEN&gt;</code>（也支持用户 Bearer token）。
            </div>
          </div>
          <div>
            <div className="fo-guide-title">字段</div>
            <ul className="fo-guide-list">
              <li>
                <code>factoryOrderNo</code>：工厂令号编号（必填，按它 upsert）
              </li>
              <li>
                <code>model</code>：型号（机型，如 A320 / B737NG）；<code>aircraftRef</code>：架次 / 飞机参考（如 A320-B-6055）
              </li>
              <li>
                <code>name</code>、<code>remark</code>：可选
              </li>
              <li>
                <code>historyBookNo</code>：履历本编号（旧数据/同步兼容）；<br />
                质量履历本在页面为<b>文件上传</b>，同步可传 <code>historyBookObjectId</code>（EADAF 对象存储
                objectId，需先上传）与 <code>historyBookFileName</code>（文件名）
              </li>
              <li>
                <code>extInfo</code>：扩展信息（对象或 JSON 字符串，按可变 JSON 保存）
              </li>
            </ul>
          </div>
          <div>
            <div className="fo-guide-title">请求示例（支持单条对象、对象数组或 {'{ items: [...] }'}）</div>
            <pre className="fo-json">{syncExample}</pre>
          </div>
          <div className="fo-guide-note">
            返回：<code>{'{ source, total, created, updated, failed: [{ index, factoryOrderNo, reason }] }'}</code>
            ；同一编号重复同步会更新字段、来源并刷新 syncedAt。
          </div>
        </Space>
      </Modal>
    </PageContainer>
  );
}
