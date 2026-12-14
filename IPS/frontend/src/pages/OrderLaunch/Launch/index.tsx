/**
 * 令号投产向导（FixHeaderPage）
 *
 * 步骤：选工厂令号 → 选产品/修理方式 → 匹配已发布 BOP 方案 → 填计划起止 → 预览说明
 * 提交：POST /api/ips/orders/launch → 成功跳令号详情。
 *
 * MES 供应商不保证提供工厂令号时，可在本页手工创建工厂令号/产品；
 * 产品、修理方式、已发布 BOP 方案标签后提供「去创建」链接（BOP 新窗口打开，避免丢向导内容）。
 */
import {
  ProForm,
  ProFormDatePicker,
  ProFormDependency,
  ProFormInstance,
  ProFormSelect,
  ProFormText,
} from '@ant-design/pro-components';
import { Alert, Button, Card, Form, Input, Modal, Space, Tag } from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import FixHeaderPage from '@/components/FixHeaderPage';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { REPAIR_METHOD_OPTIONS } from '@/constants/enums';
import { launchOrder } from '@/services/orders';
import {
  createProduct,
  listBopSchemes,
  listFactoryOrders,
  listProducts,
} from '@/services/master';
import { createFactoryOrderAdmin } from '@/services/factoryOrders';
import { HistoryBookField } from '@/components/FactoryOrderHistoryBook';
import { getApiData, getApiErrorMessage, isApiSuccess, parseApiListResponse } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';
import { DEFAULT_APP_SETTINGS, getAppSettings, type AppSettings } from '@/services/appSettings';
import './index.scss';

function toDateStr(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (typeof v === 'string') return v.slice(0, 10);
  if (dayjs.isDayjs(v)) return v.format('YYYY-MM-DD');
  return dayjs(v as string | number | Date).format('YYYY-MM-DD');
}

type SelectOption = { label: string; value: string; model?: string };

/** 标签后的创建链接：有 href 时新窗口打开，否则打开本页弹窗 */
function LabelLink({
  href,
  children,
  onClick,
}: {
  href?: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <Button
      type="link"
      size="small"
      href={href}
      target={href ? '_blank' : undefined}
      rel={href ? 'noreferrer' : undefined}
      onClick={onClick}
      style={{ padding: 0, height: 'auto', fontSize: 12 }}
    >
      {children}
    </Button>
  );
}

/** 卡片分区标题：序号 + 标题 + 说明 */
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
    <div className="launch-section">
      <span className="launch-section__index">{index}</span>
      <div>
        <div className="launch-section__title">{title}</div>
        {desc ? <div className="launch-section__desc">{desc}</div> : null}
      </div>
    </div>
  );
}

export default function OrderLaunchWizard() {
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<ProFormInstance>(null);

  const [factoryOrders, setFactoryOrders] = useState<SelectOption[]>([]);
  const [factoryOrderNos, setFactoryOrderNos] = useState<string[]>([]);
  const [products, setProducts] = useState<SelectOption[]>([]);
  const [repairMethod, setRepairMethod] = useState<string>('OVERHAUL');
  const [productModel, setProductModel] = useState<string | undefined>(undefined);
  const [refreshTick, setRefreshTick] = useState(0);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [formValues, setFormValues] = useState<Record<string, unknown>>({
    repairMethod: 'OVERHAUL',
  });
  const [bopOptions, setBopOptions] = useState<SelectOption[]>([]);

  const [factoryOpen, setFactoryOpen] = useState(false);
  const [factoryDefaults, setFactoryDefaults] = useState<{ factoryOrderNo?: string }>({});
  const [factorySaving, setFactorySaving] = useState(false);
  const [factoryForm] = Form.useForm();

  const [productOpen, setProductOpen] = useState(false);
  const [productSaving, setProductSaving] = useState(false);
  const [productForm] = Form.useForm();

  const loadOptions = useCallback(async () => {
    const [factoryRes, productRes] = await Promise.all([
      listFactoryOrders({ pageSize: 500 }),
      listProducts({ pageSize: 500 }),
    ]);
    const { items: factories } = parseApiListResponse<{
      id?: string;
      factoryOrderNo: string;
      name?: string;
      model?: string;
      historyBookNo?: string;
      aircraftRef?: string;
    }>(factoryRes);
    setFactoryOrders(
      factories
        .filter((item) => item.id)
        .map((item) => ({
          label: `${item.factoryOrderNo}${item.name ? `（${item.name}）` : ''}${
            item.model ? ` · ${item.model}` : ''
          }${item.aircraftRef ? ` · ${item.aircraftRef}` : ''}`,
          value: item.id!,
        })),
    );
    setFactoryOrderNos(factories.map((item) => item.factoryOrderNo));

    const { items: productItems } = parseApiListResponse<{
      id?: string;
      productNo: string;
      name?: string;
      model?: string;
    }>(productRes);
    setProducts(
      productItems
        .filter((item) => item.id)
        .map((item) => ({
          label: `${item.productNo}${item.name ? `（${item.name}）` : ''}${
            item.model ? ` · ${item.model}` : ''
          }`,
          value: item.id!,
          model: item.model,
        })),
    );
  }, []);

  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  // 编号前缀取服务端通用设置
  useEffect(() => {
    let active = true;
    void getAppSettings().then((res) => {
      if (!active || !isApiSuccess(res)) return;
      const data = getApiData<AppSettings>(res);
      if (data) setAppSettings(data);
    });
    return () => {
      active = false;
    };
  }, []);

  // 从「新建 BOP」新窗口回到本页时，刷新下拉选项
  useEffect(() => {
    const onFocus = () => {
      void loadOptions();
      setRefreshTick((tick) => tick + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadOptions]);

  const factoryPrefix = appSettings.factoryOrderNoPrefix;

  /** 按「前缀 + YYYYMM + 2 位流水」生成本月下一个工厂令号 */
  const suggestFactoryOrderNo = () => {
    const base = `${factoryPrefix}${dayjs().format('YYYYMM')}-`;
    const seqs = factoryOrderNos
      .filter((no) => no.startsWith(base))
      .map((no) => Number.parseInt(no.slice(base.length), 10))
      .filter((n) => Number.isFinite(n));
    const next = (seqs.length ? Math.max(...seqs) : 0) + 1;
    return `${base}${String(next).padStart(2, '0')}`;
  };

  const openFactoryModal = () => {
    setFactoryDefaults({ factoryOrderNo: suggestFactoryOrderNo() });
    setFactoryOpen(true);
  };

  const submitFactoryOrder = async () => {
    const values = await factoryForm.validateFields();
    setFactorySaving(true);
    try {
      const res = await createFactoryOrderAdmin({
        factoryOrderNo: String(values.factoryOrderNo).trim(),
        name: values.name ? String(values.name).trim() : undefined,
        model: values.model ? String(values.model).trim() : undefined,
        historyBookObjectId: values.historyBookObjectId
          ? String(values.historyBookObjectId).trim()
          : undefined,
        historyBookFileName: values.historyBookFileName
          ? String(values.historyBookFileName).trim()
          : undefined,
        aircraftRef: values.aircraftRef ? String(values.aircraftRef).trim() : undefined,
        extInfo: values.extInfo ? String(values.extInfo).trim() : undefined,
      });
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '手工创建工厂令号失败'));
        return;
      }
      const created = getApiData<{ id?: string }>(res);
      message.success('工厂令号已创建，已自动选中');
      setFactoryOpen(false);
      factoryForm.resetFields();
      await loadOptions();
      if (created?.id) formRef.current?.setFieldsValue({ factoryOrderId: created.id });
    } finally {
      setFactorySaving(false);
    }
  };

  const submitProduct = async () => {
    const values = await productForm.validateFields();
    setProductSaving(true);
    try {
      const res = await createProduct({
        productNo: String(values.productNo).trim(),
        name: values.name ? String(values.name).trim() : undefined,
        model: values.model ? String(values.model).trim() : undefined,
        batchSerial: values.batchSerial ? String(values.batchSerial).trim() : undefined,
        historyBookNo: values.historyBookNo ? String(values.historyBookNo).trim() : undefined,
      });
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '新建产品失败'));
        return;
      }
      const created = getApiData<{ id?: string; model?: string }>(res);
      message.success('产品已创建，已自动选中');
      setProductOpen(false);
      productForm.resetFields();
      await loadOptions();
      if (created?.id) {
        formRef.current?.setFieldsValue({ productId: created.id, bopSchemeId: undefined });
        setProductModel(created.model ?? values.model);
      }
    } finally {
      setProductSaving(false);
    }
  };

  const submit = async (values: Record<string, unknown>) => {
    setSubmitting(true);
    try {
      const res = await launchOrder({
        factoryOrderId: String(values.factoryOrderId),
        productId: String(values.productId),
        repairMethod: values.repairMethod as
          | 'OVERHAUL'
          | 'CHECK'
          | 'DETECT'
          | 'OIL_SEAL'
          | 'TROUBLESHOOT',
        bopSchemeId: String(values.bopSchemeId),
        workshopOrderNo: values.workshopOrderNo
          ? String(values.workshopOrderNo)
          : undefined,
        planStartDate: toDateStr(values.planStartDate),
        planEndDate: toDateStr(values.planEndDate),
      });
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '投产失败'));
        return;
      }
      const data = getApiData<{ workshopOrder?: { id?: string }; workCards?: unknown[] }>(res);
      const cardCount = data?.workCards?.length ?? 0;
      message.success(`投产成功，已生成 ${cardCount} 张工卡`);
      navigate(data?.workshopOrder?.id ? `/plan/orders/${data.workshopOrder.id}` : '/plan/orders');
    } finally {
      setSubmitting(false);
    }
  };

  const bopCreateHref = `/craft/bop?new=1&repairMethod=${encodeURIComponent(repairMethod)}${
    productModel ? `&productModel=${encodeURIComponent(productModel)}` : ''
  }`;

  const factoryLabel =
    factoryOrders.find((option) => option.value === formValues.factoryOrderId)?.label ?? '—';
  const productLabel =
    products.find((option) => option.value === formValues.productId)?.label ?? '—';
  const methodLabel =
    REPAIR_METHOD_OPTIONS.find((option) => option.value === formValues.repairMethod)?.label ?? '—';
  const bopLabel =
    bopOptions.find((option) => option.value === formValues.bopSchemeId)?.label ?? '—';
  const planWindow = `${toDateStr(formValues.planStartDate) ?? '未填'} ~ ${toDateStr(formValues.planEndDate) ?? '未填'}`;
  const ready = Boolean(
    formValues.factoryOrderId &&
      formValues.productId &&
      formValues.repairMethod &&
      formValues.bopSchemeId,
  );

  return (
    <FixHeaderPage
      title={<PageContainerTitleWithBack title="令号投产" backTo="/plan/orders" />}
      extra={
        <Space>
          <Button onClick={() => navigate('/plan/orders')}>取消</Button>
          <Button type="primary" loading={submitting} onClick={() => formRef.current?.submit()}>
            确认投产
          </Button>
        </Space>
      }
    >
      <div className="launch-page">
        <div className="launch-hero">
          <div className="launch-hero__title">新建车间令号并投产</div>
          <div className="launch-hero__desc">
            选择工厂令号、产品与已发布 BOP 方案；系统将创建车间令号、冻结 BOP 实例、批量生成待生效工卡，并建立单台计划与 WBS
            根节点。MES 未下发工厂令号、缺产品/BOP 方案时，可点字段后的链接就地创建。
          </div>
        </div>

        <ProForm
          formRef={formRef}
          layout="vertical"
          submitter={false}
          onFinish={submit}
          initialValues={{ repairMethod: 'OVERHAUL' }}
          onValuesChange={(_changed, allValues) => setFormValues(allValues)}
        >
          <div className="launch-layout">
            <div className="launch-main">
              <Card
                className="launch-card"
                title={<SectionTitle index={1} title="基础信息" desc="工厂令号 / 产品 / 修理方式" />}
              >
                <div className="launch-grid">
            <ProFormSelect
              name="factoryOrderId"
              label={
                <Space size={2}>
                  工厂令号
                  <LabelLink onClick={openFactoryModal}>手工创建</LabelLink>
                </Space>
              }
              placeholder="请选择工厂令号"
              rules={[{ required: true, message: '请选择工厂令号' }]}
              options={factoryOrders}
              fieldProps={{ showSearch: true, optionFilterProp: 'label' }}
            />
            <ProFormSelect
              name="productId"
              label={
                <Space size={2}>
                  产品
                  <LabelLink onClick={() => setProductOpen(true)}>新建产品</LabelLink>
                </Space>
              }
              placeholder="请选择产品"
              rules={[{ required: true, message: '请选择产品' }]}
              options={products}
              fieldProps={{
                showSearch: true,
                optionFilterProp: 'label',
                onChange: (
                  _value: unknown,
                  option?: SelectOption | SelectOption[],
                ) => {
                  const single = Array.isArray(option) ? option[0] : option;
                  setProductModel(single?.model);
                  formRef.current?.setFieldsValue({ bopSchemeId: undefined });
                },
              }}
            />
            <ProFormSelect
              name="repairMethod"
              label={
                <Space size={2}>
                  修理方式
                  <LabelLink href={`/craft/bop?new=1&repairMethod=${encodeURIComponent(repairMethod)}`}>
                    新建维修方案
                  </LabelLink>
                </Space>
              }
              rules={[{ required: true, message: '请选择修理方式' }]}
              options={REPAIR_METHOD_OPTIONS}
              fieldProps={{
                onChange: (value: string) => {
                  setRepairMethod(value);
                  formRef.current?.setFieldsValue({ bopSchemeId: undefined });
                },
              }}
            />
                </div>
              </Card>

              <Card
                className="launch-card"
                title={
                  <SectionTitle index={2} title="BOP 方案与计划" desc="按产品型号 + 修理方式匹配已发布方案" />
                }
              >
                <div className="launch-col-full">
            <ProFormDependency name={['repairMethod', 'productId']}>
              {({ repairMethod: currentMethod, productId }) => {
                const model = products.find((option) => option.value === productId)?.model;
                const methodText =
                  REPAIR_METHOD_OPTIONS.find((option) => option.value === currentMethod)?.label ??
                  currentMethod;
                return (
                <ProFormSelect
                  name="bopSchemeId"
                  label={
                    <Space size={2}>
                      已发布 BOP 方案
                      <LabelLink href={bopCreateHref}>新建 BOP 方案</LabelLink>
                    </Space>
                  }
                  placeholder={
                    model
                      ? `按 ${model} / ${methodText} 匹配已发布方案`
                      : '请先选择产品，再按产品型号 + 修理方式匹配'
                  }
                  rules={[{ required: true, message: '请选择 BOP 方案' }]}
                  params={{ repairMethod: currentMethod, productModel: model, refreshTick }}
                  request={async (params) => {
                    const res = await listBopSchemes({
                      versionStatus: 'PUBLISHED',
                      repairMethod: params.repairMethod || undefined,
                      productModel: params.productModel || undefined,
                      pageSize: 500,
                    });
                    const { items } = parseApiListResponse<{
                      id?: string;
                      productModel: string;
                      repairMethod: string;
                      name?: string;
                    }>(res);
                    const options = items
                      .filter((i) => i.id)
                      .map((i) => ({
                        label: `${i.productModel}/${i.repairMethod}（${i.name ?? ''}）`,
                        value: i.id!,
                      }));
                    setBopOptions(options);
                    return options;
                  }}
                  fieldProps={{ showSearch: true, optionFilterProp: 'label' }}
                />
                );
              }}
            </ProFormDependency>
                </div>
                <div className="launch-grid">
                  <div className="launch-col-full">
                    <ProFormText
                      name="workshopOrderNo"
                      label="令号编号（可选）"
                      placeholder="留空则按编号规则自动生成，如 WO-UL-202612-01"
                    />
                  </div>
                  <ProFormDatePicker
                    name="planStartDate"
                    label="计划开始日期"
                    fieldProps={{ format: 'YYYY-MM-DD', style: { width: '100%' } }}
                  />
                  <ProFormDatePicker
                    name="planEndDate"
                    label="计划结束日期"
                    fieldProps={{ format: 'YYYY-MM-DD', style: { width: '100%' } }}
                  />
                </div>
              </Card>
            </div>

            <aside className="launch-side">
              <Card
                size="small"
                className="launch-summary"
                title="投产预览"
                extra={ready ? <Tag color="green">信息完整</Tag> : <Tag color="orange">待完善</Tag>}
              >
                <div className="launch-summary__row">
                  <span>工厂令号</span>
                  <b title={factoryLabel}>{factoryLabel}</b>
                </div>
                <div className="launch-summary__row">
                  <span>产品</span>
                  <b title={productLabel}>{productLabel}</b>
                </div>
                <div className="launch-summary__row">
                  <span>修理方式</span>
                  <b>{methodLabel}</b>
                </div>
                <div className="launch-summary__row">
                  <span>BOP 方案</span>
                  <b title={bopLabel}>{bopLabel}</b>
                </div>
                <div className="launch-summary__row">
                  <span>计划窗口</span>
                  <b>{planWindow}</b>
                </div>
                <div className="launch-summary__row">
                  <span>令号编号</span>
                  <b>
                    {formValues.workshopOrderNo
                      ? String(formValues.workshopOrderNo)
                      : '按规则自动生成'}
                  </b>
                </div>
                <div className="launch-summary__hint">
                  工卡数量取决于所选 BOP 方案的工序节点数，确认后不可在本页撤销。
                </div>
                <Button
                  type="primary"
                  block
                  size="large"
                  loading={submitting}
                  disabled={!ready}
                  onClick={() => formRef.current?.submit()}
                >
                  确认投产
                </Button>
              </Card>

              <Card size="small" title="将执行">
                <ol className="launch-steps">
                  <li>创建车间令号（留空时按编号规则自动生成）</li>
                  <li>冻结 BOP 实例，按方案工序批量生成待生效工卡</li>
                  <li>建立单台计划与 WBS 根节点</li>
                </ol>
              </Card>
            </aside>
          </div>
        </ProForm>

        <Modal
          title="手工创建工厂令号"
          open={factoryOpen}
          confirmLoading={factorySaving}
          destroyOnHidden
          onCancel={() => setFactoryOpen(false)}
          onOk={() => void submitFactoryOrder()}
          okText="创建并选中"
        >
          <Form form={factoryForm} layout="vertical" initialValues={factoryDefaults}>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="型号 = 机型（如 A320 / B737NG）；架次 / 飞机参考 = 本批对应的具体飞机/架次（如 A320-B-6055）；质量履历本请上传文件。"
            />
            <Form.Item
              name="factoryOrderNo"
              label="工厂令号"
              rules={[{ required: true, message: '请输入工厂令号' }]}
              extra={`唯一编号；规则：前缀 + YYYYMM + “-” + 2 位流水（当前前缀 ${factoryPrefix}，本月流水已自动 +1，可修改）；MES/PCS 同步按该编号 upsert`}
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
            <Space size={12} style={{ display: 'flex' }} align="start">
              <Form.Item
                name="model"
                label="型号"
                style={{ flex: 1 }}
                extra="机型/装备型号（如 A320、B737NG）；建议与所选产品的装备型号一致——投产匹配以产品型号 + 方案适用型号为准"
              >
                <Input placeholder="如 A320 / B737NG" maxLength={64} />
              </Form.Item>
              <Form.Item
                name="aircraftRef"
                label="架次 / 飞机参考"
                style={{ flex: 1 }}
                extra="本批对应的具体飞机/架次标识（如 A320-B-6055 或 B-6088）；不参与 BOP 匹配/排产"
              >
                <Input placeholder="如 A320-B-6055" maxLength={64} />
              </Form.Item>
            </Space>
            <HistoryBookField form={factoryForm} />
            <Form.Item
              name="extInfo"
              label="扩展信息（JSON，可选）"
              rules={[
                {
                  validator: async (_rule, value) => {
                    const text = String(value ?? '').trim();
                    if (!text) return;
                    try {
                      JSON.parse(text);
                    } catch {
                      throw new Error('扩展信息必须是合法 JSON');
                    }
                  },
                },
              ]}
              extra={'外部系统（MES/PCS 等）的扩展字段，按 JSON 保存；如 {"mesNo":"M-0001","line":"L2"}'}
            >
              <Input.TextArea
                rows={3}
                placeholder={'可选，例如：{"mesNo":"M-0001","line":"L2"}'}
                style={{ fontFamily: "'Cascadia Mono', Consolas, monospace", fontSize: 12 }}
              />
            </Form.Item>
          </Form>
        </Modal>

        <Modal
          title="新建产品"
          open={productOpen}
          confirmLoading={productSaving}
          destroyOnHidden
          onCancel={() => setProductOpen(false)}
          onOk={() => void submitProduct()}
          okText="创建并选中"
        >
          <Form form={productForm} layout="vertical">
            <Form.Item
              name="productNo"
              label="产品编号"
              rules={[{ required: true, message: '请输入产品编号' }]}
              extra="产品唯一定位编码，如 LG-A320-NLG"
            >
              <Input placeholder="如 PRD-LG-A320" maxLength={64} />
            </Form.Item>
            <Form.Item name="name" label="名称" extra="产品展示名称，如 A320 前起落架">
              <Input placeholder="如 A320 起落架" maxLength={128} />
            </Form.Item>
            <Form.Item name="model" label="装备型号" extra="用于匹配 BOP 方案（需与方案「适用型号」一致）；与工厂令号「型号」同维度">
              <Input placeholder="如 A320" maxLength={64} />
            </Form.Item>
            <Form.Item
              name="batchSerial"
              label="批架次"
              extra="产品制造批架次（如 B-6055 / B-2026-002）；OPWeb 工卡序列号优先取该值；与工厂令号「架次/飞机参考」不是同一字段"
            >
              <Input placeholder="如 B-6055" maxLength={64} />
            </Form.Item>
            <Form.Item
              name="historyBookNo"
              label="履历本号（产品）"
              extra="产品履历本的编号/文号（如 HB-LG-A320-001）；工厂令号的「质量履历本」为文件上传，在新建工厂令号弹窗中上传"
            >
              <Input placeholder="如 HB-2026-001" maxLength={64} />
            </Form.Item>
          </Form>
        </Modal>
      </div>
    </FixHeaderPage>
  );
}
