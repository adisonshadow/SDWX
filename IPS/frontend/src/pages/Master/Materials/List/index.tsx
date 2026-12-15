/**
 * 物料主数据列表 /master/materials
 *
 * 聚合检索：关键字（编码/名称/规格/型号/行业编码）+ 标签（任一/全部）+ 角色 + 启停。
 * 新建/编辑走 MaterialEditDrawer；停用不删除，被引用信息在详情页。
 */
import { CopyOutlined, EditOutlined, PlusOutlined, ProfileOutlined } from '@ant-design/icons';
import type { ActionType } from '@ant-design/pro-components';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Typography } from 'antd';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MaterialEditDrawer } from '@/components/material/MaterialEditDrawer';
import {
  TABLE_ACTION_COLUMN_BASE,
  TableActions,
  TableActionButton,
} from '@/components/TableActions';
import { UrlSyncedProTable } from '@/components/UrlSyncedProTable';
import { DEFAULT_PRO_TABLE_OPTIONS } from '@/constants/proTable';
import { useMaterialTags } from '@/hooks/useMaterialTags';
import { useProTableSearchCollapse } from '@/hooks/useProTableSearchCollapse';
import {
  duplicateMaterial,
  listMaterialsPage,
  updateMaterial,
} from '@/services/materials';
import { getApiData, getApiErrorMessage, parseApiListResponse } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import { materialColumns } from '../schema';

export default function MaterialListPage() {
  const navigate = useNavigate();
  const actionRef = useRef<ActionType | undefined>(undefined);
  const search = useProTableSearchCollapse('master.materials');
  const { tags } = useMaterialTags();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<Record<string, any> | null>(null);

  const reload = () => actionRef.current?.reload();

  const openCreate = () => {
    setEditing(null);
    setDrawerOpen(true);
  };

  const openEdit = (record: Record<string, any>) => {
    setEditing(record);
    setDrawerOpen(true);
  };

  const toggleEnabled = (record: Record<string, any>) => {
    const next = record.enabled === false;
    const hint = next
      ? '启用后重新出现在物料选择器中。'
      : `停用后不再出现在新建 BOM/工序的物料选择器中，历史引用（BOM ${
          record.refCount?.bomNodes ?? 0
        } 处 / 工序 ${record.refCount?.operations ?? 0} 处）保留。`;
    modal.confirm({
      title: next ? '启用该物料？' : '停用该物料？',
      content: hint,
      onOk: async () => {
        try {
          await updateMaterial(record.id, { enabled: next });
          message.success(next ? '已启用' : '已停用');
          reload();
        } catch (e) {
          message.error(getApiErrorMessage(e, '操作失败'));
        }
      },
    });
  };

  const duplicate = (record: Record<string, any>) => {
    modal.confirm({
      title: '复制为新物料？',
      content: `将复制 ${record.materialNo} 的规格与标签，生成编码 ${record.materialNo}-C（可再改）。`,
      onOk: async () => {
        try {
          const res = await duplicateMaterial(record.id);
          const data = getApiData<{ material?: { id?: string } }>(res);
          message.success('已复制');
          reload();
          if (data?.material?.id) navigate(`/master/materials/${data.material.id}`);
        } catch (e) {
          message.error(getApiErrorMessage(e, '复制失败'));
        }
      },
    });
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <UrlSyncedProTable<Record<string, any>>
        actionRef={actionRef}
        rowKey="id"
        headerTitle="物料主数据"
        defaultPageSize={20}
        scroll={{ x: 'max-content' }}
        search={search}
        urlFilterKeys={['keyword', 'tagCodes', 'tagMode', 'role', 'enabled']}
        urlArrayKeys={['tagCodes']}
        options={DEFAULT_PRO_TABLE_OPTIONS}
        columns={[
          {
            title: '关键字',
            dataIndex: 'keyword',
            width: 220,
            hideInTable: true,
            fieldProps: { placeholder: '编码/名称/规格/型号/行业编码' },
          },
          {
            title: '标签',
            dataIndex: 'tagCodes',
            hideInTable: true,
            valueType: 'select',
            fieldProps: {
              mode: 'multiple',
              allowClear: true,
              maxTagCount: 'responsive',
              optionFilterProp: 'label',
              placeholder: '按标签筛选',
              options: [...new Set(tags.map((t) => String(t.tagGroup)))].map((group) => ({
                label: group,
                options: tags
                  .filter((t) => String(t.tagGroup) === group)
                  .map((t) => ({ label: t.tagName, value: t.tagCode })),
              })),
            },
          },
          {
            title: '标签匹配',
            dataIndex: 'tagMode',
            hideInTable: true,
            valueType: 'select',
            fieldProps: {
              allowClear: true,
              options: [
                { label: '任一标签', value: 'or' },
                { label: '全部标签', value: 'and' },
              ],
            },
          },
          ...materialColumns,
          {
                  ...TABLE_ACTION_COLUMN_BASE,
                  width: 290,
            render: (_, record) => (
              <TableActions>
                <TableActionButton
                  title="详情"
                  icon={<ProfileOutlined />}
                  onClick={() => navigate(`/master/materials/${record.id}`)}
                />
                <TableActionButton
                  title="编辑"
                  icon={<EditOutlined />}
                  onClick={() => openEdit(record)}
                />
                <TableActionButton
                  title="复制"
                  icon={<CopyOutlined />}
                  onClick={() => duplicate(record)}
                />
                <TableActionButton
                  title={record.enabled === false ? '启用' : '停用'}
                  danger={record.enabled !== false}
                  onClick={() => toggleEnabled(record)}
                />
              </TableActions>
            ),
          },
        ]}
        request={async (params) => {
          const res = await listMaterialsPage({
            keyword: params.keyword,
            tagCodes: Array.isArray(params.tagCodes) ? params.tagCodes : undefined,
            tagMode: (params.tagMode as 'and' | 'or') || 'or',
            role: params.role,
            enabled:
              params.enabled === undefined || params.enabled === ''
                ? undefined
                : String(params.enabled) === 'true',
            page: params.current,
            pageSize: params.pageSize,
          });
          return parseApiListResponse<Record<string, any>>(res);
        }}
        toolBarRender={() => [
          <Typography.Text key="hint" type="secondary" style={{ fontSize: 12 }}>
            共 {tags.length} 个标签可用
          </Typography.Text>,
          <Button
            key="add"
            type="primary"
            className="btn-gradient-primary"
            icon={<PlusOutlined />}
            onClick={openCreate}
          >
            新建物料
          </Button>,
        ]}
      />

      <MaterialEditDrawer
        open={drawerOpen}
        record={editing}
        onClose={() => setDrawerOpen(false)}
        onSaved={() => reload()}
      />
    </PageContainer>
  );
}
