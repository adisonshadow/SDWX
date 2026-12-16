/**
 * 维修资源 — OPWeb 修理执行弹窗的选项配置
 * 数据源：IPS/master/RepairResource（通用 CRUD）
 *
 * 约定：
 * - resourceType = REPAIR_METHOD（修理方法）→ OPWeb「修理方法」选项
 * - resourceType = EQUIPMENT / TOOLING（设备 / 工装工具）→ OPWeb「修理设备/工装」选项
 */
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { PageContainer } from '@ant-design/pro-components';
import { Alert, Button, Form, Input, Modal, Select, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import {
  TABLE_ACTION_COLUMN_BASE,
  TableActions,
  TableActionButton,
} from '@/components/TableActions';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { RESOURCE_TYPE_LABELS, RESOURCE_TYPE_OPTIONS } from '@/constants/enums';
import { useProTableSearchCollapse } from '@/hooks/useProTableSearchCollapse';
import {
  createRepairResource,
  deleteRepairResource,
  listRepairResources,
  updateRepairResource,
} from '@/services/master';
import { listWorkstationsCrud } from '@/services/workstation';
import { getApiErrorMessage, isApiSuccess, parseApiListResponse } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';

const RESOURCE_TYPE_COLORS: Record<string, string> = {
  REPAIR_METHOD: 'blue',
  EQUIPMENT: 'green',
  TOOLING: 'orange',
  GAUGE: 'purple',
  CONSUMABLE: 'default',
};

export default function RepairResourcesPage() {
  const actionRef = useRef<ActionType | undefined>(undefined);
  const search = useProTableSearchCollapse('master.repairResources');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Record<string, any> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  const [workstations, setWorkstations] = useState<Record<string, any>[]>([]);

  useEffect(() => {
    let active = true;
    listWorkstationsCrud({ page: 1, pageSize: 200 })
      .then((res) => {
        if (active) setWorkstations(parseApiListResponse<Record<string, any>>(res).data);
      })
      .catch(() => {
        /* 默认工位下拉加载失败不影响资源维护 */
      });
    return () => {
      active = false;
    };
  }, []);

  const workstationOptions = workstations.map((ws) => ({
    value: ws.id,
    label: [ws.stationNo, ws.name].filter(Boolean).join(' · '),
  }));

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setModalOpen(true);
  };

  const openEdit = (record: Record<string, any>) => {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue({
      resourceNo: record.resourceNo,
      name: record.name,
      resourceType: record.resourceType,
      defaultWorkstationId: record.defaultWorkstationId ?? undefined,
      remark: record.remark,
    });
    setModalOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      // 可空字段不传 null：未填/清空就省略，避免 EADAF 写入校验拒绝 null
      const body: Record<string, unknown> = {
        resourceNo: String(values.resourceNo ?? '').trim(),
        name: String(values.name ?? '').trim(),
        resourceType: values.resourceType,
      };
      if (values.defaultWorkstationId) body.defaultWorkstationId = values.defaultWorkstationId;
      if (values.remark) body.remark = String(values.remark);
      const res = editing?.id
        ? await updateRepairResource(editing.id, body)
        : await createRepairResource(body);
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, editing ? '更新失败' : '创建失败'));
        return;
      }
      message.success(editing ? '资源已更新' : '资源已创建');
      setModalOpen(false);
      actionRef.current?.reload();
    } finally {
      setSubmitting(false);
    }
  };

  const doDelete = (record: Record<string, any>) => {
    modal.confirm({
      title: '确认删除该维修资源？',
      content: `将删除 ${record.name ?? ''}（${record.resourceNo ?? ''}）。已保存的修理记录不受影响。`,
      okButtonProps: { danger: true },
      onOk: async () => {
        if (!record.id) return;
        const res = await deleteRepairResource(record.id);
        if (!isApiSuccess(res)) {
          message.error(getApiErrorMessage(res, '删除失败'));
          return;
        }
        message.success('已删除');
        actionRef.current?.reload();
      },
    });
  };

  const columns: ProColumns<Record<string, any>>[] = [
    {
      title: '资源编号',
      dataIndex: 'resourceNo',
      width: 160,
      copyable: true,
    },
    {
      title: '名称',
      dataIndex: 'name',
      ellipsis: true,
    },
    {
      title: '类型',
      dataIndex: 'resourceType',
      width: 130,
      valueType: 'select',
      fieldProps: { options: RESOURCE_TYPE_OPTIONS, allowClear: true },
      render: (_, r) =>
        r.resourceType ? (
          <Tag color={RESOURCE_TYPE_COLORS[r.resourceType] ?? 'default'}>
            {RESOURCE_TYPE_LABELS[r.resourceType] ?? r.resourceType}
          </Tag>
        ) : (
          '—'
        ),
    },
    {
      title: '默认工位',
      dataIndex: 'defaultWorkstationId',
      width: 180,
      hideInSearch: true,
      render: (_, r) =>
        workstationOptions.find((o) => o.value === r.defaultWorkstationId)?.label ??
        r.defaultWorkstationId ??
        '—',
    },
    {
      title: '备注',
      dataIndex: 'remark',
      ellipsis: true,
      hideInSearch: true,
    },
    {
      ...TABLE_ACTION_COLUMN_BASE,
      width: 140,
      render: (_, record) => (
        <TableActions>
          <TableActionButton
            title="编辑"
            icon={<EditOutlined />}
            onClick={() => openEdit(record)}
          />
          <TableActionButton
            title="删除"
            icon={<DeleteOutlined />}
            danger
            onClick={() => doDelete(record)}
          />
        </TableActions>
      ),
    },
  ];

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        title="OPWeb 修理执行弹窗的选项在这里维护"
        description={
          <>
            <div>· 类型为「修理方法」的资源 → OPWeb「修理方法」下拉选项；</div>
            <div>· 类型为「设备」或「工装工具」的资源 → OPWeb「修理设备/工装」下拉选项。</div>
            <div>OPWeb 弹窗支持多选，也支持直接输入新增选项；新增内容随该条修理记录保存。</div>
          </>
        }
      />
      <UrlSyncedProTable<Record<string, any>>
        actionRef={actionRef}
        rowKey="id"
        headerTitle="维修资源"
        defaultPageSize={20}
        scroll={{ x: 'max-content' }}
        search={search}
        urlFilterKeys={['resourceNo', 'name', 'resourceType']}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        columns={columns}
        request={async (params) => {
          const res = await listRepairResources({
            resourceNo: params.resourceNo,
            name: params.name,
            resourceType: params.resourceType,
            page: params.current,
            pageSize: params.pageSize,
          });
          return parseApiListResponse<Record<string, any>>(res);
        }}
        toolBarRender={() => [
          <Button
            key="add"
            type="primary"
            className="btn-gradient-primary"
            icon={<PlusOutlined />}
            onClick={openCreate}
          >
            新建资源
          </Button>,
        ]}
      />

      <Modal
        title={editing ? '编辑维修资源' : '新建维修资源'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        forceRender
        width={520}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="resourceNo"
            label="资源编号"
            rules={[{ required: true, message: '请填写资源编号' }]}
          >
            <Input placeholder="如 RES-METHOD-05 / RES-EQUIP-01" disabled={!!editing} />
          </Form.Item>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: '请填写名称' }]}
          >
            <Input placeholder="如 激光熔覆 / 数控磨床 / 专用工装" />
          </Form.Item>
          <Form.Item
            name="resourceType"
            label="类型"
            rules={[{ required: true, message: '请选择类型' }]}
          >
            <Select
              options={RESOURCE_TYPE_OPTIONS}
              placeholder="选择类型（修理方法 / 设备 / 工装工具等）"
            />
          </Form.Item>
          <Form.Item name="defaultWorkstationId" label="默认工位">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              options={workstationOptions}
              placeholder="可选，默认工位"
            />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
