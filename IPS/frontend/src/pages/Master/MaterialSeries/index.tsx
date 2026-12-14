/**
 * 物料族管理 /master/material-series
 *
 * 同一件的不同年份型号容器（如 MAT-TK-SEAL-2021 / 2024）。
 * 维护：新建 / 编辑 / 删除；被物料引用时不可删除，需先在物料编辑中清空「所属物料族」。
 */
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Card, Form, Input, Modal, Space, Switch, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import {
  createMaterialSeries,
  deleteMaterialSeries,
  listMaterialSeries,
  updateMaterialSeries,
  type MaterialSeriesDto,
} from '@/services/materials';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';

export default function MaterialSeriesPage() {
  const [items, setItems] = useState<MaterialSeriesDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MaterialSeriesDto | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listMaterialSeries();
      const data = getApiData<{ items?: MaterialSeriesDto[] }>(res);
      setItems(data?.items ?? []);
    } catch (e) {
      message.error(getApiErrorMessage(e, '物料族加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ enabled: true });
    setModalOpen(true);
  };

  const openEdit = (record: MaterialSeriesDto) => {
    setEditing(record);
    form.setFieldsValue({
      seriesCode: record.seriesCode,
      seriesName: record.seriesName ?? '',
      baseNo: record.baseNo ?? '',
      category: record.category ?? '',
      enabled: record.enabled !== false,
    });
    setModalOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const body = {
        seriesCode: values.seriesCode?.trim(),
        seriesName: values.seriesName?.trim() || undefined,
        baseNo: values.baseNo?.trim() || null,
        category: values.category?.trim() || null,
        enabled: values.enabled !== false,
      };
      if (editing) await updateMaterialSeries(editing.id, body);
      else await createMaterialSeries(body);
      message.success(editing ? '物料族已更新' : '物料族已创建');
      setModalOpen(false);
      void load();
    } catch (e) {
      message.error(getApiErrorMessage(e, editing ? '更新失败' : '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const remove = (record: MaterialSeriesDto) => {
    const members = record.members ?? [];
    modal.confirm({
      title: `删除物料族 ${record.seriesCode}？`,
      content: members.length
        ? `该族当前有 ${members.length} 个成员物料（${members.map((m) => m.materialNo).join('、')}）。需先在物料编辑中清空「所属物料族」后再删除。`
        : '删除后不可恢复；已引用该族的历史数据不会自动修改。',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMaterialSeries(record.id);
          message.success('物料族已删除');
          void load();
        } catch (e) {
          message.error(getApiErrorMessage(e, '删除失败'));
        }
      },
    });
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Card
        title="物料族"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>
              刷新
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新建物料族
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          物料族用于把同一件的不同年份/型号归为一族，供替代关系与选型使用。被物料引用时不可删除；可在物料编辑抽屉中将「所属物料族」清空以解除归属。
        </Typography.Paragraph>
        <Table<MaterialSeriesDto>
          rowKey="id"
          size="middle"
          loading={loading}
          dataSource={items}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          columns={[
            { title: '族编码', dataIndex: 'seriesCode', width: 180 },
            { title: '族名称', dataIndex: 'seriesName', width: 200, render: (v) => v || '-' },
            { title: '基型号', dataIndex: 'baseNo', width: 140, render: (v) => v || '-' },
            { title: '分类', dataIndex: 'category', width: 120, render: (v) => v || '-' },
            {
              title: '状态',
              dataIndex: 'enabled',
              width: 90,
              render: (v) => <Tag color={v === false ? 'default' : 'green'}>{v === false ? '停用' : '启用'}</Tag>,
            },
            {
              title: '成员物料',
              dataIndex: 'members',
              render: (_, record) => {
                const members = record.members ?? [];
                if (!members.length) return <span style={{ color: '#999' }}>暂无成员</span>;
                return (
                  <Space size={[4, 4]} wrap>
                    {members.map((m) => (
                      <Tag key={m.id ?? m.materialNo} color="blue">
                        {m.materialNo}
                        {m.name ? ` · ${m.name}` : ''}
                      </Tag>
                    ))}
                  </Space>
                );
              },
            },
            {
              title: '操作',
              width: 140,
              fixed: 'right',
              render: (_, record) => (
                <Space size={4}>
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(record)}>
                    编辑
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => remove(record)}
                  >
                    删除
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={editing ? `编辑物料族 · ${editing.seriesCode}` : '新建物料族'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="seriesCode"
            label="族编码"
            rules={[{ required: true, message: '请填写族编码' }]}
          >
            <Input placeholder="如 SER-TK-SEAL" disabled={!!editing} />
          </Form.Item>
          <Form.Item name="seriesName" label="族名称">
            <Input placeholder="如 密封圈系列" />
          </Form.Item>
          <Form.Item name="baseNo" label="基型号">
            <Input placeholder="可空" />
          </Form.Item>
          <Form.Item name="category" label="分类">
            <Input placeholder="可空，如 密封件" />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
