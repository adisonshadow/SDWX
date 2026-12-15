/**
 * BOM 方案列表 /craft/bom
 *
 * 列表展示方案编码、适用主体（根物料）、版本状态与引用情况；
 * 新建时可指定主体物料；「引用关系」弹窗展示被引用 / 引用他人。
 */
import { CopyOutlined, EditOutlined, LinkOutlined, PlusOutlined } from '@ant-design/icons';
import type { ActionType } from '@ant-design/pro-components';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Form, Input, Modal, Space, Table, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MaterialPicker } from '@/components/material/MaterialPicker';
import {
  TABLE_ACTION_COLUMN_BASE,
  TableActions,
  TableActionButton,
} from '@/components/TableActions';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { VersionActions } from '@/components/craft/VersionActions';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { useProTableSearchCollapse } from '@/hooks/useProTableSearchCollapse';
import {
  cloneBomScheme,
  createBomScheme,
  getBomImpact,
  listBomSchemes,
  obsoleteBomScheme,
  publishBomScheme,
  reviseBomScheme,
} from '@/services/craft';
import { listMaterialOptions } from '@/services/materials';
import { getApiData, getApiErrorMessage, isApiSuccess, parseApiListResponse } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';
import { bomSchemeColumns } from '../schema';

interface ImpactState {
  open: boolean;
  scheme?: Record<string, any> | null;
  referencedBy: Record<string, any>[];
  refTargets: Record<string, any>[];
  loading: boolean;
}

export default function BomSchemeListPage() {
  const navigate = useNavigate();
  const actionRef = useRef<ActionType | undefined>(undefined);
  const search = useProTableSearchCollapse('craft.bom');
  const [createOpen, setCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  const [materialMap, setMaterialMap] = useState<Record<string, { materialNo?: string; name?: string }>>({});
  const [impact, setImpact] = useState<ImpactState>({
    open: false,
    referencedBy: [],
    refTargets: [],
    loading: false,
  });

  const reload = () => actionRef.current?.reload();

  useEffect(() => {
    void listMaterialOptions({ limit: 100, includeDisabled: true })
      .then((res) => {
        const data = getApiData<{ items: Array<Record<string, any>> }>(res);
        const map: Record<string, { materialNo?: string; name?: string }> = {};
        for (const m of data?.items ?? []) {
          map[m.value] = { materialNo: m.materialNo, name: m.name };
        }
        setMaterialMap(map);
      })
      .catch(() => setMaterialMap({}));
  }, []);

  const handleCreate = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const res = await createBomScheme({
        productModel: values.productModel,
        bomNo: values.bomNo || null,
        rootMaterialId: values.rootMaterialId || null,
        name: values.name || null,
        remark: values.remark || null,
      });
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '创建失败'));
        return;
      }
      const data = getApiData<{ scheme?: { id?: string } }>(res);
      message.success('已创建编制中方案');
      setCreateOpen(false);
      form.resetFields();
      if (data?.scheme?.id) navigate(`/craft/bom/${data.scheme.id}/edit`);
      else reload();
    } catch (e) {
      message.error(getApiErrorMessage(e, '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const openImpact = async (record: Record<string, any>) => {
    setImpact({ open: true, scheme: record, referencedBy: [], refTargets: [], loading: true });
    try {
      const res = await getBomImpact(record.id);
      const data = getApiData<{ referencedBy?: any[]; refTargets?: any[] }>(res);
      setImpact({
        open: true,
        scheme: record,
        referencedBy: data?.referencedBy ?? [],
        refTargets: data?.refTargets ?? [],
        loading: false,
      });
    } catch (e) {
      message.error(getApiErrorMessage(e, '加载引用关系失败'));
      setImpact((prev) => ({ ...prev, loading: false }));
    }
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <UrlSyncedProTable<Record<string, any>>
        actionRef={actionRef}
        rowKey="id"
        headerTitle="BOM 方案"
        scroll={{ x: 'max-content' }}
        search={search}
        urlFilterKeys={['productModel', 'versionStatus']}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        columns={[
          ...bomSchemeColumns,
          {
                  ...TABLE_ACTION_COLUMN_BASE,
                  width: 430,
            render: (_, record) => (
              <TableActions>
                <TableActionButton
                  title="编辑结构"
                  icon={<EditOutlined />}
                  onClick={() => navigate(`/craft/bom/${record.id}/edit`)}
                />
                <TableActionButton
                  title="引用关系"
                  icon={<LinkOutlined />}
                  onClick={() => void openImpact(record)}
                />
                <TableActionButton
                  title="克隆"
                  icon={<CopyOutlined />}
                  onClick={async () => {
                    setSubmitting(true);
                    try {
                      const res = await cloneBomScheme(record.id);
                      if (!isApiSuccess(res)) {
                        message.error(getApiErrorMessage(res, '克隆失败'));
                        return;
                      }
                      const data = getApiData<{ scheme?: { id?: string } }>(res);
                      message.success('已克隆为编制中');
                      if (data?.scheme?.id) navigate(`/craft/bom/${data.scheme.id}/edit`);
                      else reload();
                    } catch (e) {
                      message.error(getApiErrorMessage(e, '克隆失败'));
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                />
                <VersionActions
                  compact
                  status={record.versionStatus}
                  loading={submitting}
                  onPublish={async () => {
                    try {
                      await publishBomScheme(record.id);
                      message.success('已发布');
                      reload();
                    } catch (e: any) {
                      const detail = e?.data as { issues?: Array<{ message: string }> } | undefined;
                      const first = detail?.issues?.find((i) => i.message);
                      message.error(getApiErrorMessage(e, '发布失败') + (first ? `：${first.message}` : ''));
                    }
                  }}
                  onObsolete={async () => {
                    try {
                      await obsoleteBomScheme(record.id);
                      message.success('已作废');
                      reload();
                    } catch (e) {
                      message.error(getApiErrorMessage(e, '作废失败'));
                    }
                  }}
                  onRevise={async () => {
                    setSubmitting(true);
                    try {
                      const res = await reviseBomScheme(record.id);
                      const data = getApiData<{ scheme?: { id?: string } }>(res);
                      message.success('已升版');
                      if (data?.scheme?.id) navigate(`/craft/bom/${data.scheme.id}/edit`);
                      else reload();
                    } catch (e) {
                      message.error(getApiErrorMessage(e, '升版失败'));
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                />
              </TableActions>
            ),
          },
        ]}
        request={async (params) => {
          const res = await listBomSchemes({
            productModel: params.productModel,
            versionStatus: params.versionStatus,
            page: params.current,
            pageSize: params.pageSize,
          });
          const parsed = parseApiListResponse<Record<string, any>>(res);
          parsed.data = (parsed.data ?? []).map((row) => {
            const mat = row.rootMaterialId ? materialMap[row.rootMaterialId] : undefined;
            return {
              ...row,
              rootMaterialNo: mat?.materialNo,
              rootMaterialName: mat?.name,
            };
          });
          return parsed;
        }}
        toolBarRender={() => [
          <Button
            key="new"
            type="primary"
            className="btn-gradient-primary"
            icon={<PlusOutlined />}
            onClick={() => {
              form.resetFields();
              setCreateOpen(true);
            }}
          >
            新建 BOM
          </Button>,
        ]}
      />

      <Modal
        title="新建 BOM 方案"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreate()}
        confirmLoading={submitting}
        destroyOnHidden
        width={560}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="productModel"
            label="适用装备型号"
            rules={[{ required: true, message: '请输入装备型号' }]}
          >
            <Input placeholder="如 A320 / B737NG" />
          </Form.Item>
          <Form.Item name="name" label="方案名称">
            <Input placeholder="如 A320 主起落架大修 BOM" />
          </Form.Item>
          <Form.Item name="rootMaterialId" label="适用主体物料">
            <MaterialPicker role="ROOT" placeholder="搜索主体物料（可稍后在结构里设置根节点）" />
          </Form.Item>
          <Form.Item
            name="bomNo"
            label="方案编码"
            tooltip="留空自动生成，如 BOM-A320-MLG-001"
          >
            <Input placeholder="留空自动生成" />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`引用关系 · ${impact.scheme?.bomNo ?? impact.scheme?.name ?? ''}`}
        open={impact.open}
        onCancel={() => setImpact((prev) => ({ ...prev, open: false }))}
        footer={null}
        width={820}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div>
            <Typography.Title level={5}>被其它方案引用（{impact.referencedBy.length}）</Typography.Title>
            <Table<Record<string, any>>
              rowKey={(r) => `${r.bomSchemeId}-${r.bomNodeId}`}
              size="small"
              loading={impact.loading}
              pagination={false}
              dataSource={impact.referencedBy}
              locale={{ emptyText: '没有被引用' }}
              columns={[
                {
                  title: '引用方方案',
                  dataIndex: 'bomNo',
                  render: (_, r) => (
                    <Space size={4}>
                      <a onClick={() => navigate(`/craft/bom/${r.bomSchemeId}/edit`)}>
                        {r.bomNo || r.schemeName || r.bomSchemeId}
                      </a>
                      <Tag>{r.versionStatus}</Tag>
                    </Space>
                  ),
                },
                { title: '项号', dataIndex: 'itemNo', width: 90 },
                { title: '机型', dataIndex: 'productModel', width: 100 },
              ]}
            />
          </div>
          <div>
            <Typography.Title level={5}>本方案引用的部件（{impact.refTargets.length}）</Typography.Title>
            <Table<Record<string, any>>
              rowKey={(r) => `${r.bomNodeId}`}
              size="small"
              loading={impact.loading}
              pagination={false}
              dataSource={impact.refTargets}
              locale={{ emptyText: '未引用其它方案' }}
              columns={[
                { title: '项号', dataIndex: 'itemNo', width: 90 },
                {
                  title: '被引用方案',
                  dataIndex: 'targetBomNo',
                  render: (_, r) => (
                    <Space size={4}>
                      <span>{r.targetBomNo || r.targetName || r.refBomSchemeId}</span>
                      <Tag>v{r.targetVersion ?? 1}</Tag>
                      {r.latestVersion ? <Tag color="orange">有新版本 v{r.latestVersion}</Tag> : null}
                    </Space>
                  ),
                },
                { title: '状态', dataIndex: 'targetStatus', width: 100 },
              ]}
            />
          </div>
        </Space>
      </Modal>
    </PageContainer>
  );
}
