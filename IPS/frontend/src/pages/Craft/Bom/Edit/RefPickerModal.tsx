/**
 * 引用部件：选择已发布方案 → 选择其中「非叶节点」。
 */
import { Alert, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBomTree, listBomSchemes } from '@/services/craft';
import { getApiData, getApiErrorMessage, parseApiListResponse } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';

export interface RefPickResult {
  schemeId: string;
  schemeNo?: string | null;
  schemeName?: string | null;
  nodeId: string;
  materialId?: string | null;
  materialNo?: string | null;
  materialName?: string | null;
  itemNo?: string | null;
  childCount: number;
}

export interface RefPickerModalProps {
  open: boolean;
  onClose: () => void;
  onPick: (result: RefPickResult) => void;
}

interface SchemeOption {
  value: string;
  label: string;
  bomNo?: string | null;
  name?: string | null;
}

export function RefPickerModal({ open, onClose, onPick }: RefPickerModalProps) {
  const [schemes, setSchemes] = useState<SchemeOption[]>([]);
  const [schemeId, setSchemeId] = useState<string | undefined>();
  const [nodes, setNodes] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>();

  const loadSchemes = useCallback(async () => {
    try {
      const res = await listBomSchemes({ versionStatus: 'PUBLISHED', pageSize: 100 });
      const list = parseApiListResponse<Record<string, any>>(res).data ?? [];
      setSchemes(
        list.map((s) => ({
          value: s.id,
          label: `${s.bomNo || s.name || s.id} · ${s.productModel ?? ''} v${s.version ?? 1}`,
          bomNo: s.bomNo,
          name: s.name,
        })),
      );
    } catch (e) {
      message.error(getApiErrorMessage(e, '加载已发布方案失败'));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSchemeId(undefined);
    setNodes([]);
    setSelectedId(undefined);
    void loadSchemes();
  }, [open, loadSchemes]);

  const loadNodes = async (id: string) => {
    setLoading(true);
    try {
      const res = await getBomTree(id, 0);
      const data = getApiData<{ nodes?: Record<string, any>[] }>(res);
      const list = data?.nodes ?? [];
      const childCount = new Map<string, number>();
      for (const n of list) {
        if (n.parentClientKey) childCount.set(n.parentClientKey, (childCount.get(n.parentClientKey) ?? 0) + 1);
      }
      setNodes(
        list.map((n) => ({ ...n, childCount: childCount.get(n.clientKey) ?? 0 })),
      );
    } catch (e) {
      message.error(getApiErrorMessage(e, '加载方案节点失败'));
    } finally {
      setLoading(false);
    }
  };

  const assembled = useMemo(() => nodes.filter((n) => (n.childCount ?? 0) > 0), [nodes]);
  const selected = nodes.find((n) => n.clientKey === selectedId);
  const scheme = schemes.find((s) => s.value === schemeId);

  return (
    <Modal
      title="引用部件（其它 BOM 方案的非叶节点）"
      open={open}
      width={860}
      onCancel={onClose}
      destroyOnHidden
      okButtonProps={{ disabled: !selected }}
      okText="引用该部件"
      onOk={() => {
        if (!selected || !schemeId) return;
        onPick({
          schemeId,
          schemeNo: scheme?.bomNo,
          schemeName: scheme?.name,
          nodeId: selected.clientKey,
          materialId: selected.materialId,
          materialNo: selected.material?.materialNo,
          materialName: selected.material?.name,
          itemNo: selected.itemNo,
          childCount: selected.childCount ?? 0,
        });
        onClose();
      }}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message="引用即冻结：引用的是该方案当前版本；对方升版不会自动跟随，可在节点属性里手动「更新到最新版本」。"
        />
        <Select
          style={{ width: '100%' }}
          placeholder="选择已发布的 BOM 方案"
          showSearch
          optionFilterProp="label"
          options={schemes}
          value={schemeId}
          onChange={(val) => {
            setSchemeId(val);
            setSelectedId(undefined);
            void loadNodes(val);
          }}
        />
        <Table<Record<string, any>>
          rowKey="clientKey"
          size="small"
          loading={loading}
          dataSource={assembled}
          pagination={false}
          scroll={{ y: 320 }}
          rowSelection={{
            type: 'radio',
            selectedRowKeys: selectedId ? [selectedId] : [],
            onChange: (keys) => setSelectedId(String(keys[0])),
          }}
          onRow={(record) => ({ onClick: () => setSelectedId(record.clientKey) })}
          columns={[
            { title: '项号', dataIndex: 'itemNo', width: 90 },
            {
              title: '物料',
              dataIndex: 'materialNo',
              render: (_, r) => (
                <Space size={4}>
                  <Typography.Text code>{r.material?.materialNo ?? '—'}</Typography.Text>
                  <span>{r.material?.name ?? ''}</span>
                </Space>
              ),
            },
            {
              title: '标签',
              dataIndex: 'tags',
              width: 180,
              render: (_, r) => (
                <Space size={2} wrap>
                  {(r.material?.tags ?? []).map((t: any) => (
                    <Tag key={t.tagCode} color={t.color || undefined} style={{ marginInlineEnd: 0 }}>
                      {t.tagName}
                    </Tag>
                  ))}
                </Space>
              ),
            },
            { title: '子件数', dataIndex: 'childCount', width: 80 },
            { title: '用量', dataIndex: 'quantity', width: 70 },
          ]}
        />
      </Space>
    </Modal>
  );
}

export default RefPickerModal;
