/**
 * 物料编辑抽屉：新建 / 编辑共用（列表页与详情页复用）。
 */
import { Col, Drawer, Form, Input, Row, Select, Space, Switch, Button } from 'antd';
import { useEffect, useState } from 'react';
import { TagSelect } from '@/components/material/TagSelect';
import {
  createMaterial,
  listMaterialSeries,
  updateMaterial,
} from '@/services/materials';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';

export interface MaterialEditDrawerProps {
  open: boolean;
  /** 传 record 为编辑，null/undefined 为新建 */
  record?: Record<string, any> | null;
  onClose: () => void;
  onSaved?: (material: Record<string, any>) => void;
}

function toTagCodes(record?: Record<string, any> | null): string[] {
  if (!record) return [];
  if (Array.isArray(record.tags)) return record.tags.map((t: any) => t.tagCode).filter(Boolean);
  if (typeof record.tagCodes === 'string') return record.tagCodes.split(',').filter(Boolean);
  return [];
}

export function MaterialEditDrawer({ open, record, onClose, onSaved }: MaterialEditDrawerProps) {
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [seriesOptions, setSeriesOptions] = useState<Array<{ label: string; value: string }>>([]);
  const editing = !!record?.id;

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    form.setFieldsValue({
      materialNo: record?.materialNo,
      name: record?.name,
      spec: record?.spec,
      modelNo: record?.modelNo,
      industryCode: record?.industryCode,
      manufacturer: record?.manufacturer,
      unit: record?.unit || '件',
      tagCodes: toTagCodes(record),
      seriesId: record?.seriesId ?? undefined,
      enabled: record?.enabled !== false,
      independentRepair: !!record?.independentRepair,
      outsourceType: record?.outsourceType,
      outsourceParty: record?.outsourceParty,
      binCode: record?.binCode,
      remark: record?.remark,
    });
    void listMaterialSeries()
      .then((res) => {
        const data = getApiData<{ items: Array<Record<string, any>> }>(res);
        setSeriesOptions(
          (data?.items ?? []).map((s) => ({
            value: String(s.id),
            label: `${s.seriesCode} ${s.seriesName ?? ''}`.trim(),
          })),
        );
      })
      .catch(() => setSeriesOptions([]));
  }, [open, record, form]);

  const submit = async () => {
    const values = await form.validateFields();
    if (!values.tagCodes || values.tagCodes.length === 0) {
      message.warning('请至少选择一个结构角色标签');
      return;
    }
    const body: Record<string, unknown> = {
      materialNo: values.materialNo?.trim(),
      name: values.name,
      spec: values.spec ?? null,
      modelNo: values.modelNo ?? null,
      industryCode: values.industryCode ?? null,
      manufacturer: values.manufacturer ?? null,
      unit: values.unit ?? '件',
      tagCodes: values.tagCodes,
      seriesId: values.seriesId ?? null,
      enabled: values.enabled !== false,
      independentRepair: !!values.independentRepair,
      outsourceType: values.outsourceType ?? null,
      outsourceParty: values.outsourceParty ?? null,
      binCode: values.binCode ?? null,
      remark: values.remark ?? null,
    };
    setSubmitting(true);
    try {
      const res = editing ? await updateMaterial(record.id, body) : await createMaterial(body);
      const data = getApiData<{ material?: Record<string, any> }>(res);
      message.success(editing ? '物料已更新' : '物料已创建');
      onSaved?.(data?.material ?? {});
      onClose();
    } catch (e) {
      message.error(getApiErrorMessage(e, editing ? '更新失败' : '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      title={editing ? `编辑物料 · ${record?.materialNo ?? ''}` : '新建物料'}
      width={720}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={submitting} onClick={() => void submit()}>
            保存
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical">
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              name="materialNo"
              label="物料编码"
              rules={[{ required: true, message: '请填写物料编码' }]}
            >
              <Input placeholder="如 MAT-LG-OUTCYL" disabled={editing} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="name" label="名称" rules={[{ required: true, message: '请填写名称' }]}>
              <Input placeholder="如 外筒（主支柱）" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="spec" label="规格">
              <Input placeholder="如 Φ120×320" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="modelNo" label="型号 / 图号">
              <Input placeholder="如 TK-2024-A1" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              name="industryCode"
              label="行业统一编码"
              tooltip="航材目录/行业标准件号，可空；重复时仅提示"
            >
              <Input placeholder="如 HB-6601-01" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="manufacturer" label="生产单位">
              <Input placeholder="承制单位" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={8}>
            <Form.Item name="unit" label="计量单位">
              <Input placeholder="件 / 套 / 根" />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="seriesId" label="所属物料族">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={seriesOptions}
                placeholder="版本族（可空）"
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="binCode" label="默认货位">
              <Input placeholder="如 D-04" />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item
          name="tagCodes"
          label="标签"
          rules={[{ required: true, message: '请至少选择一个结构角色标签' }]}
        >
          <TagSelect />
        </Form.Item>
        <Row gutter={16}>
          <Col span={8}>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="independentRepair" label="独立修理项" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="outsourceType" label="委外属性" tooltip="计划属性：是否默认委外">
              <Input />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="outsourceParty" label="默认委外方">
              <Input />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="remark" label="备注">
          <Input.TextArea rows={3} />
        </Form.Item>
      </Form>
    </Drawer>
  );
}

export default MaterialEditDrawer;
