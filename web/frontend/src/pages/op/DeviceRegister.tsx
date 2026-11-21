/**
 * DeviceRegister — OPWeb 测量设备管理
 *
 * 数据与 IPS「测量设备管理」(/master/measurement-equipment) 同源（IPS:master:MeasurementEquipment）。
 * OPWeb 只允许新增；编辑/删除需要到 IPS 使用管理员身份操作。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Form, Input, Modal, Select, Table, Tag, Tooltip } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useOPHeader } from '../../layout/OPHeaderContext';
import { fetchMeasuringTools, registerTool } from '../../api/opApi';
import type { MeasuringTool } from '@fmms/shared';

const STATUS_META: Record<string, { label: string; color: string }> = {
  online: { label: '在用', color: 'green' },
  normal: { label: '在用', color: 'green' },
  pending_calibration: { label: '待校准', color: 'gold' },
  offline: { label: '故障', color: 'red' },
  fault: { label: '故障', color: 'red' },
};

const STATUS_OPTIONS = [
  { value: 'normal', label: '在用' },
  { value: 'pending_calibration', label: '待校准' },
  { value: 'fault', label: '故障' },
];

const DEVICE_TYPE_OPTIONS = [
  { value: 'handheld_cmm', label: '手持式三坐标 (handheld_cmm)' },
  { value: 'deflection_gauge', label: '挠度测量仪 (deflection_gauge)' },
  { value: 'camera', label: '拍照相机 (camera)' },
  { value: 'endoscope', label: '内窥镜 (endoscope)' },
  { value: 'barcode', label: '条码扫描枪 (barcode)' },
];

export default function DeviceRegister({ onBack }: { onBack: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [devices, setDevices] = useState<MeasuringTool[]>([]);
  const [loading, setLoading] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetchMeasuringTools()
      .then((res) => setDevices(res.items))
      .catch((e: Error) => message.error(`加载测量设备失败：${e.message}`))
      .finally(() => setLoading(false));
  }, [message]);

  useEffect(() => {
    load();
  }, [load]);

  const openAdd = useCallback(() => {
    form.resetFields();
    form.setFieldsValue({ status: 'normal' });
    setAddOpen(true);
  }, [form]);

  const rightButtons = useMemo(
    () => [{ key: 'add', label: '添加设备', icon: <PlusOutlined />, onClick: openAdd }],
    [openAdd],
  );

  useOPHeader({ title: '测量设备管理', onBack, rightButtons, onRefresh: load });

  const submitAdd = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const code = `ME-${Date.now().toString(36).toUpperCase()}`;
      const serialNo = (values.serialNo as string | undefined)?.trim() || code;
      await registerTool({
        tool_code: code,
        tool_name: values.name,
        serial_no: serialNo,
        tool_model: values.model ?? undefined,
        device_type: values.deviceType ?? undefined,
        status: values.status ?? 'normal',
        connection_params: values.deviceType ? { deviceType: values.deviceType } : undefined,
      });
      message.success('测量设备已添加');
      setAddOpen(false);
      load();
    } catch (e) {
      message.error(`添加失败：${(e as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const askIps = (action: string) => {
    message.warning(`请到 IPS 测量设备管理，使用管理员身份${action}`);
  };

  const columns = useMemo(
    () => [
      {
        title: '设备名称',
        dataIndex: 'tool_name',
        key: 'tool_name',
        render: (value: string) => (
          <span style={{ color: 'var(--op-text-primary)', fontWeight: 600 }}>{value || '—'}</span>
        ),
      },
      {
        title: '型号/规格',
        dataIndex: 'tool_model',
        key: 'tool_model',
        render: (value: string) => value || '—',
      },
      {
        title: '设备编号',
        dataIndex: 'serial_no',
        key: 'serial_no',
        render: (value: string, record: MeasuringTool) => value || record.tool_code,
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        render: (value: string) => {
          const meta = STATUS_META[value] ?? { label: value || '—', color: 'default' };
          return <Tag color={meta.color}>{meta.label}</Tag>;
        },
      },
      {
        title: '操作',
        key: 'actions',
        width: 130,
        render: (_: unknown, record: MeasuringTool) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title="请到 IPS 测量设备管理使用管理员身份编辑">
              <Button
                type="text"
                icon={<EditOutlined />}
                onClick={() => askIps('编辑')}
                style={{ color: 'var(--op-text-disabled)', cursor: 'not-allowed' }}
                aria-label={`编辑 ${record.tool_name}`}
              />
            </Tooltip>
            <Tooltip title="请到 IPS 测量设备管理使用管理员身份删除">
              <Button
                type="text"
                icon={<DeleteOutlined />}
                onClick={() => askIps('删除')}
                style={{ color: 'var(--op-text-disabled)', cursor: 'not-allowed' }}
                aria-label={`删除 ${record.tool_name}`}
              />
            </Tooltip>
          </div>
        ),
      },
    ],
    // askIps 只使用稳定的 message
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (
    <div className="op-body">
      <Table<MeasuringTool>
        className="op-equipment-table"
        rowKey={(record) => record.id ?? record.tool_code}
        dataSource={devices}
        columns={columns}
        loading={loading}
        pagination={false}
        locale={{ emptyText: '暂无测量设备' }}
      />

      <Modal
        title="添加测量设备"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        onOk={() => void submitAdd()}
        confirmLoading={submitting}
        destroyOnHidden
        width={560}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="name"
            label="设备名称"
            rules={[{ required: true, message: '请填写设备名称' }]}
          >
            <Input size="large" placeholder="如：数显千分尺" />
          </Form.Item>
          <Form.Item name="model" label="型号/规格">
            <Input size="large" placeholder="如：0-25mm/0.001" />
          </Form.Item>
          <Form.Item name="serialNo" label="设备编号">
            <Input size="large" placeholder="资产/出厂编号，留空自动生成" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select size="large" options={STATUS_OPTIONS} />
          </Form.Item>
          <Form.Item name="deviceType" label="适配程序设备类型（可选）">
            <Select
              size="large"
              allowClear
              options={DEVICE_TYPE_OPTIONS}
              placeholder="暂未接入 measurement-exe 可不填"
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
