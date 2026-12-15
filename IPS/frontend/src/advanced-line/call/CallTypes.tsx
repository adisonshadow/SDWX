/**
 * 呼叫类型配置
 *
 * 安灯不再用声音：每个呼叫类型选红灯 / 黄灯，measurement-exe 轮询安灯状态时按这个颜色点灯。
 */
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Form, Input, Modal, Select, Space, Switch, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { crudCreate, crudDelete, crudList, crudUpdate } from '@/services/crud';
import { request } from '@/utils/request';
import { message } from '@/utils/antdAppApis';

type LightColor = 'red' | 'yellow';

interface CallTypeRow {
  id: string;
  typeCode: string;
  typeName: string;
  enabled?: boolean;
  lightColor?: LightColor | null;
  roleIds?: string;
}

interface RoleOption {
  id: string;
  name: string;
  code?: string;
}

const LIGHT_OPTIONS = [
  { value: 'red', label: '红灯（需立即处理）' },
  { value: 'yellow', label: '黄灯（需关注）' },
];

function parseRoles(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function lightTag(value?: LightColor | null) {
  if (value === 'red') return <Tag color="red">红灯</Tag>;
  if (value === 'yellow') return <Tag color="gold">黄灯</Tag>;
  return <Tag>未配置</Tag>;
}

export default function CallTypesPage() {
  const [items, setItems] = useState<CallTypeRow[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<CallTypeRow | null>(null);
  const [form] = Form.useForm();

  const load = () => {
    crudList<CallTypeRow>('service', 'CallType', { pageSize: 100 })
      .then((res) => setItems(res.data.items ?? []))
      .catch((e: Error) => message.error(e.message));
  };

  useEffect(() => {
    load();
    request<{ items: RoleOption[] }>('/api/ips/call-roles')
      .then((res) => setRoles(res.data.items ?? []))
      .catch(() => setRoles([]));
  }, []);

  const roleName = (id: string) => roles.find((role) => role.id === id)?.name ?? id;

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ enabled: true, lightColor: 'yellow', roleIds: [] });
    setOpen(true);
  };

  const openEdit = (row: CallTypeRow) => {
    setEditing(row);
    form.setFieldsValue({
      ...row,
      lightColor: row.lightColor ?? 'yellow',
      roleIds: parseRoles(row.roleIds),
    });
    setOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    const body = {
      typeCode: values.typeCode,
      typeName: values.typeName,
      enabled: values.enabled !== false,
      lightColor: values.lightColor === 'red' ? 'red' : 'yellow',
      roleIds: JSON.stringify(values.roleIds ?? []),
    };
    try {
      if (editing) await crudUpdate('service', 'CallType', editing.id, body);
      else await crudCreate('service', 'CallType', body);
      setOpen(false);
      load();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <PageContainer
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新建
        </Button>
      }
    >
      <Table
        rowKey="id"
        dataSource={items}
        pagination={false}
        columns={[
          { title: '编码', dataIndex: 'typeCode' },
          { title: '名称', dataIndex: 'typeName' },
          { title: '启用', dataIndex: 'enabled', render: (v: boolean) => (v === false ? '否' : '是') },
          {
            title: '安灯颜色',
            dataIndex: 'lightColor',
            render: (v: LightColor | null) => lightTag(v),
          },
          {
            title: '角色',
            dataIndex: 'roleIds',
            render: (v: string) => parseRoles(v).map((id) => <Tag key={id}>{roleName(id)}</Tag>),
          },
          {
              title: '操作',
              width: 150,
              render: (_, row) => (
                <Space size={4}>
                  <Button
                    type="link"
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => openEdit(row)}
                  >
                    编辑
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() =>
                    crudDelete('service', 'CallType', row.id)
                      .then(load)
                      .catch((e: Error) => message.error(e.message))
                  }
                  >
                    删除
                  </Button>
                </Space>
              ),
          },
        ]}
      />
      <Modal
        title={editing ? '编辑呼叫类型' : '新建呼叫类型'}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={submit}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="typeCode" label="编码" rules={[{ required: true }]}>
            <Input disabled={!!editing} />
          </Form.Item>
          <Form.Item name="typeName" label="名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item
            name="lightColor"
            label="安灯颜色"
            rules={[{ required: true, message: '请选择红灯或黄灯' }]}
          >
            <Select options={LIGHT_OPTIONS} placeholder="请选择红灯或黄灯" />
          </Form.Item>
          <Form.Item name="roleIds" label="对应角色">
            <Select mode="multiple" options={roles.map((role) => ({ value: role.id, label: role.name }))} />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
