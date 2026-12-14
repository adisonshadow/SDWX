/**
 * 物料标签字典 /master/material-tags
 *
 * 分组维护：ROLE（互斥）/ SIZE（互斥）/ SOURCE（互斥）/ CRITICALITY（可叠加）/ OTHER（可叠加）。
 * 内置标签不可删除，只能停用；被物料引用的自定义标签不可删除。
 */
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import {
  Button,
  Card,
  ColorPicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  TableActions,
  TableActionButton,
} from '@/components/TableActions';
import { TAG_GROUP_LABEL, TAG_GROUP_ORDER, useMaterialTags } from '@/hooks/useMaterialTags';
import {
  createMaterialTag,
  deleteMaterialTag,
  updateMaterialTag,
  type MaterialTagDto,
} from '@/services/materials';
import { getApiErrorMessage } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';

const GROUP_EXCLUSIVE: Record<string, boolean> = {
  ROLE: true,
  SIZE: true,
  SOURCE: true,
  CRITICALITY: false,
  OTHER: false,
};

export default function MaterialTagsPage() {
  const { tags, loading, reload } = useMaterialTags();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MaterialTagDto | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    await reload(true);
  }, [reload]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const grouped = useMemo(() => {
    return TAG_GROUP_ORDER.map((group) => ({
      group,
      exclusive: GROUP_EXCLUSIVE[group],
      items: tags
        .filter((t) => String(t.tagGroup ?? 'OTHER') === group)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
    }));
  }, [tags]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ tagGroup: 'OTHER', exclusive: false, sortOrder: 10, enabled: true });
    setModalOpen(true);
  };

  const openEdit = (record: MaterialTagDto) => {
    setEditing(record);
    form.setFieldsValue({
      tagCode: record.tagCode,
      tagName: record.tagName,
      tagGroup: record.tagGroup,
      exclusive: record.exclusive ?? GROUP_EXCLUSIVE[String(record.tagGroup)] ?? false,
      color: record.color ?? undefined,
      sortOrder: record.sortOrder ?? 0,
      enabled: record.enabled !== false,
    });
    setModalOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    const color =
      typeof values.color === 'string'
        ? values.color
        : values.color?.toHexString
          ? values.color.toHexString()
          : undefined;
    setSubmitting(true);
    try {
      if (editing) {
        await updateMaterialTag(editing.id, {
          tagName: values.tagName,
          tagGroup: values.tagGroup,
          exclusive: values.exclusive,
          color: color ?? null,
          sortOrder: values.sortOrder,
          enabled: values.enabled,
        });
        message.success('标签已更新');
      } else {
        await createMaterialTag({
          tagCode: values.tagCode,
          tagName: values.tagName,
          tagGroup: values.tagGroup,
          exclusive: values.exclusive,
          color: color ?? null,
          sortOrder: values.sortOrder,
          enabled: values.enabled,
        });
        message.success('标签已创建');
      }
      setModalOpen(false);
      await load();
    } catch (e) {
      message.error(getApiErrorMessage(e, editing ? '更新失败' : '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const remove = (record: MaterialTagDto) => {
    modal.confirm({
      title: `删除标签「${record.tagName}」？`,
      content:
        record.usedCount && record.usedCount > 0
          ? `该标签已被 ${record.usedCount} 个物料引用，删除会被拒绝；请改为停用。`
          : '删除后不可恢复。内置标签只能停用。',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMaterialTag(record.id);
          message.success('已删除');
          await load();
        } catch (e) {
          message.error(getApiErrorMessage(e, '删除失败'));
        }
      },
    });
  };

  return (
    <PageContainer
      pageHeaderRender={() => <></>}
      header={{ title: '物料标签' }}
    >
      <Card
        title="标签字典"
        loading={loading}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建标签
          </Button>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
          互斥组（结构角色 / 尺寸级别 / 加工来源）同一物料只能选 1 个；关键性、管理属性可多选叠加。
          内置标签不可删除，只能停用。
        </Typography.Paragraph>
        <Space direction="vertical" size={20} style={{ width: '100%' }}>
          {grouped.map(({ group, exclusive, items }) => (
            <div key={group}>
              <Typography.Title level={5} style={{ marginBottom: 8 }}>
                {TAG_GROUP_LABEL[group] ?? group}
                <Tag style={{ marginLeft: 8 }} color={exclusive ? 'orange' : 'default'}>
                  {exclusive ? '组内互斥' : '可叠加'}
                </Tag>
              </Typography.Title>
              <Table<MaterialTagDto>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={items}
                columns={[
                  {
                    title: '编码',
                    dataIndex: 'tagCode',
                    width: 160,
                    render: (v: string) => <Typography.Text code>{v}</Typography.Text>,
                  },
                  {
                    title: '名称',
                    dataIndex: 'tagName',
                    width: 180,
                    render: (v: string, r) => (
                      <Tag color={r.color || undefined}>{v}</Tag>
                    ),
                  },
                  {
                    title: '排序',
                    dataIndex: 'sortOrder',
                    width: 80,
                    render: (v) => v ?? '—',
                  },
                  {
                    title: '被引用物料',
                    dataIndex: 'usedCount',
                    width: 110,
                    render: (v) => v ?? 0,
                  },
                  {
                    title: '状态',
                    dataIndex: 'enabled',
                    width: 90,
                    render: (v) =>
                      v === false ? <Tag color="red">停用</Tag> : <Tag color="green">启用</Tag>,
                  },
                  {
                    title: '操作',
                    width: 120,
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
                          onClick={() => remove(record)}
                        />
                      </TableActions>
                    ),
                  },
                ]}
              />
            </div>
          ))}
        </Space>
      </Card>

      <Modal
        title={editing ? `编辑标签 · ${editing.tagCode}` : '新建标签'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        destroyOnHidden
        width={560}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="tagCode"
            label="标签编码"
            rules={[
              { required: true, message: '请填写标签编码' },
              { pattern: /^[A-Z][A-Z0-9_]{1,63}$/, message: '大写字母开头，仅 A-Z/0-9/下划线' },
            ]}
          >
            <Input placeholder="如 CUSTOM_TAG" disabled={!!editing} />
          </Form.Item>
          <Form.Item
            name="tagName"
            label="标签名称"
            rules={[{ required: true, message: '请填写标签名称' }]}
          >
            <Input placeholder="如 易损件" />
          </Form.Item>
          <Form.Item name="tagGroup" label="分组" rules={[{ required: true }]}>
            <Select
              options={TAG_GROUP_ORDER.map((g) => ({
                label: `${TAG_GROUP_LABEL[g] ?? g}${GROUP_EXCLUSIVE[g] ? '（互斥）' : '（可叠加）'}`,
                value: g,
              }))}
              onChange={(g) =>
                form.setFieldsValue({ exclusive: GROUP_EXCLUSIVE[String(g)] ?? false })
              }
            />
          </Form.Item>
          <Form.Item name="exclusive" label="组内互斥" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="color" label="颜色">
            <ColorPicker />
          </Form.Item>
          <Form.Item name="sortOrder" label="排序">
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
