/**
 * BOM 结构编辑 /craft/bom/:id/edit
 *
 * 空间布局：工具条 + 左树右属性 + 底部摊平明细清单。
 * 支持：零件 / 部件 / 部件引用（其它方案非叶节点）、拖拽排序与移动、批量粘贴、
 * 校验面板、明细导出、引用版本更新、提升为部件方案。
 */
import {
  ApartmentOutlined,
  BlockOutlined,
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  DownOutlined,
  LinkOutlined,
  PlusOutlined,
  SearchOutlined,
  UpOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  InputNumber,
  List,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Tree,
  Typography,
} from 'antd';
import type { DataNode } from 'antd/es/tree';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import FixHeaderPage from '@/components/FixHeaderPage';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { VersionActions } from '@/components/craft/VersionActions';
import { VersionStatusTag } from '@/components/craft/VersionStatusTag';
import { MaterialPicker } from '@/components/material/MaterialPicker';
import {
  obsoleteBomScheme,
  promoteBomNode,
  publishBomScheme,
  refreshBomNodeRef,
  reviseBomScheme,
  saveBomTree,
  validateBomScheme,
  getBomTree,
  type BomTreeSaveNode,
} from '@/services/craft';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import { message, modal } from '@/utils/antdAppApis';
import PasteModal, { type PasteRow } from './PasteModal';
import RefPickerModal, { type RefPickResult } from './RefPickerModal';
import {
  appendChild,
  childrenOf,
  computeFlat,
  computeItemNos,
  descendants,
  hasChildren,
  localValidate,
  moveNode,
  newKey,
  type LocalIssue,
  type LocalNode,
} from './treeModel';

function toLocalNode(raw: Record<string, any>): LocalNode {
  return {
    clientKey: String(raw.clientKey ?? raw.id),
    id: raw.id,
    parentClientKey: raw.parentClientKey ?? null,
    nodeKind: (raw.nodeKind as LocalNode['nodeKind']) ?? 'PART',
    materialId: raw.materialId ?? null,
    material: raw.material ?? null,
    quantity: Number(raw.quantity ?? 1),
    unit: raw.unit ?? null,
    sortOrder: Number(raw.sortOrder ?? 0),
    sourceManufacturer: raw.sourceManufacturer ?? null,
    remark: raw.remark ?? null,
    refBomSchemeId: raw.refBomSchemeId ?? null,
    refBomNodeId: raw.refBomNodeId ?? null,
    refInfo: raw.refInfo ?? null,
    issues: raw.issues ?? [],
  };
}

const KIND_LABEL: Record<string, string> = { PART: '零件', ASSEMBLY: '部件', REF: '引用' };
const KIND_COLOR: Record<string, string> = { PART: 'cyan', ASSEMBLY: 'geekblue', REF: 'purple' };

/** 服务端 issue 用 nodeId；已有节点 clientKey=id，统一成 clientKey 供定位/高亮/节点提示使用 */
function normalizeServerIssues(list: LocalIssue[] | undefined, nodes: LocalNode[]): LocalIssue[] {
  return (list ?? []).map((issue) => {
    if (issue.clientKey) return issue;
    if (issue.nodeId && nodes.some((n) => n.clientKey === issue.nodeId || n.id === issue.nodeId)) {
      return { ...issue, clientKey: issue.nodeId };
    }
    return issue;
  });
}

/** 去重：同 code + 节点只保留最后一条（本地校验优先于旧的服务端提示） */
function dedupeIssues(list: LocalIssue[]): LocalIssue[] {
  const map = new Map<string, LocalIssue>();
  for (const issue of list) {
    map.set(`${issue.code}:${issue.clientKey ?? issue.nodeId ?? ''}`, issue);
  }
  return [...map.values()];
}

export default function BomSchemeEditPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scheme, setScheme] = useState<Record<string, any> | null>(null);
  const [nodes, setNodes] = useState<LocalNode[]>([]);
  const [serverIssues, setServerIssues] = useState<LocalIssue[]>([]);
  const [serverFlat, setServerFlat] = useState<Record<string, any>[]>([]);
  const [treeData, setTreeData] = useState<Record<string, any>[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [refOpen, setRefOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  /** 服务端返回的临时校验结果（保存/发布被拒、非脏态校验）；本地再编辑时清空 */
  const [overrideIssues, setOverrideIssues] = useState<LocalIssue[]>([]);

  const readonly = scheme?.versionStatus !== 'DRAFT';

  const applyData = useCallback((data: Record<string, any>) => {
    const list: LocalNode[] = (data.nodes ?? []).map(toLocalNode);
    setScheme(data.scheme ?? null);
    setNodes(list);
    setServerIssues(normalizeServerIssues(data.issues ?? [], list));
    setServerFlat(data.flat ?? []);
    setTreeData(data.tree ?? []);
    setDirty(false);
    setOverrideIssues([]);
    setIssueOpen(false);
    setExpandedKeys(list.map((n) => n.clientKey));
    setSelectedKey((prev) => {
      if (prev && list.some((n) => n.clientKey === prev)) return prev;
      return list[0]?.clientKey ?? null;
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getBomTree(id, 1);
      const data = getApiData<Record<string, any>>(res);
      if (!data) {
        message.error('BOM 方案不存在');
        return;
      }
      applyData(data);
    } catch (e) {
      message.error(getApiErrorMessage(e, '加载 BOM 失败'));
    } finally {
      setLoading(false);
    }
  }, [id, applyData]);

  useEffect(() => {
    void load();
  }, [load]);

  const itemNos = useMemo(() => computeItemNos(nodes), [nodes]);
  const selected = nodes.find((n) => n.clientKey === selectedKey) ?? null;
  const localIssues = useMemo(() => localValidate(nodes), [nodes]);
  // 有未保存修改时以本地校验为准（服务端校验针对已保存状态，旧结果会残留过时提示）；
  // 非脏态合并服务端 + 本地；保存/发布被拒时再叠加服务端临时结果。
  const mergedIssues = useMemo(() => {
    const base = dirty ? [] : serverIssues;
    return dedupeIssues([...base, ...localIssues, ...overrideIssues]);
  }, [dirty, serverIssues, localIssues, overrideIssues]);
  const errorCount = mergedIssues.filter((i) => i.level === 'error').length;
  const warnCount = mergedIssues.filter((i) => i.level === 'warn').length;

  const flatRows = useMemo<Array<Record<string, any>>>(() => {
    const source: Array<Record<string, any>> =
      dirty || serverFlat.length === 0 ? (computeFlat(nodes) as unknown as Array<Record<string, any>>) : serverFlat;
    return source.map((r, index) => {
      const local = dirty ? (r as unknown as ReturnType<typeof computeFlat>[number]) : null;
      return {
        key: (local ? local.key : r.nodeId ?? r.path) ?? String(index),
        itemNo: local ? local.itemNo : r.itemNo,
        depth: local ? local.depth : r.depth,
        materialNo: local ? local.materialNo : r.materialNo,
        name: local ? local.name : r.name,
        spec: local ? local.spec : r.spec,
        unit: local ? local.unit : r.unit,
        qtyPerUnit: local ? local.qtyPerUnit : r.qtyPerUnit,
        totalQty: local ? local.totalQty : r.totalQty,
        nodeKind: local ? local.nodeKind : r.nodeKind,
        tags: (local ? local.tags : r.tags) ?? [],
        refBomNo: local ? local.refBomNo : r.viaRef ? r.sourceSchemeNo : null,
        remark: local ? local.remark : r.remark,
        sourceManufacturer: local ? local.sourceManufacturer : r.sourceManufacturer,
      };
    });
  }, [dirty, nodes, serverFlat]);

  const updateNode = (key: string, patch: Partial<LocalNode>) => {
    // 有子件的节点不能切为「零件」：否则保存时被服务端按部件处理，刷新后种类跳变
    if (patch.nodeKind === 'PART' && hasChildren(nodes, key)) {
      message.warning('该节点存在子件，不能设为「零件」；请先移除子件或保持「部件」');
      return;
    }
    setNodes((prev) => prev.map((n) => (n.clientKey === key ? { ...n, ...patch } : n)));
    setDirty(true);
    setOverrideIssues([]);
  };

  const afterMutate = (next: LocalNode[]) => {
    setNodes(next);
    setDirty(true);
    setOverrideIssues([]);
  };

  const addNode = (kind: 'PART' | 'ASSEMBLY') => {
    if (readonly) return;
    const parentKey = selectedKey;
    const parent = nodes.find((n) => n.clientKey === parentKey);
    if (parent?.nodeKind === 'REF') {
      message.warning('引用节点下不能挂子件');
      return;
    }
    if (!parent && nodes.length > 0) {
      message.warning('BOM 已有根节点，请选择父节点后再添加');
      return;
    }
    const key = newKey();
    const next = appendChild(nodes, parentKey, {
      clientKey: key,
      nodeKind: kind,
      materialId: null,
      material: null,
      quantity: 1,
      unit: '件',
      refBomSchemeId: null,
      refBomNodeId: null,
      refInfo: null,
      sourceManufacturer: null,
      remark: null,
    });
    afterMutate(next);
    setSelectedKey(key);
    setExpandedKeys((prev) => [...new Set([...prev, ...(parentKey ? [parentKey] : [])])]);
  };

  const addRef = (pick: RefPickResult) => {
    if (readonly) return;
    const parentKey = selectedKey;
    const parent = nodes.find((n) => n.clientKey === parentKey);
    if (parent?.nodeKind === 'REF') {
      message.warning('引用节点下不能挂子件');
      return;
    }
    const key = newKey();
    const next = appendChild(nodes, parentKey, {
      clientKey: key,
      nodeKind: 'REF',
      materialId: pick.materialId ?? null,
      material: {
        materialNo: pick.materialNo,
        name: pick.materialName,
        tags: [],
      },
      quantity: 1,
      unit: '件',
      refBomSchemeId: pick.schemeId,
      refBomNodeId: pick.nodeId,
      refInfo: {
        schemeId: pick.schemeId,
        bomNo: pick.schemeNo,
        schemeName: pick.schemeName,
        version: null,
        versionStatus: null,
        hasNewer: false,
      },
      sourceManufacturer: null,
      remark: null,
    });
    afterMutate(next);
    setSelectedKey(key);
  };

  const addPasted = (rows: PasteRow[]) => {
    if (readonly || rows.length === 0) return;
    let next = nodes;
    for (const row of rows) {
      const key = newKey();
      next = appendChild(next, selectedKey, {
        clientKey: key,
        nodeKind: 'PART',
        materialId: row.materialId,
        material: {
          materialNo: row.materialNo,
          name: row.name,
          unit: row.unit,
          tags: row.tags ?? [],
        },
        quantity: row.quantity,
        unit: row.unit ?? '件',
        refBomSchemeId: null,
        refBomNodeId: null,
        refInfo: null,
        sourceManufacturer: null,
        remark: null,
      });
    }
    afterMutate(next);
    message.success(`已加入 ${rows.length} 个子件，记得保存`);
  };

  const removeSelected = () => {
    if (!selected || readonly) return;
    const victims = new Set([selected.clientKey, ...descendants(nodes, selected.clientKey).map((n) => n.clientKey)]);
    modal.confirm({
      title: '删除该节点？',
      content: `将同时删除其 ${victims.size - 1} 个下级节点。`,
      okButtonProps: { danger: true },
      onOk: () => {
        afterMutate(nodes.filter((n) => !victims.has(n.clientKey)));
        setSelectedKey(null);
      },
    });
  };

  const onDrop = (info: any) => {
    if (readonly) return;
    const dropKey = String(info.node.key);
    const dragKey = String(info.dragNode.key);
    if (dropKey.startsWith('ref:') || dragKey.startsWith('ref:')) return;
    const dropPosArr = String(info.node.pos).split('-');
    const offset = info.dropPosition - Number(dropPosArr[dropPosArr.length - 1]);
    const position = info.dropToGap ? (offset < 0 ? 'before' : 'after') : 'inside';
    const result = moveNode(nodes, dragKey, dropKey, position);
    if ('error' in result) {
      message.warning(result.error);
      return;
    }
    afterMutate(result);
  };

  const buildTree = useCallback((): DataNode[] => {
    const matched = new Set<string>();
    if (keyword.trim()) {
      const k = keyword.trim().toLowerCase();
      for (const node of nodes) {
        const text = `${node.material?.materialNo ?? ''} ${node.material?.name ?? ''} ${itemNos.get(node.clientKey) ?? ''}`.toLowerCase();
        if (text.includes(k)) {
          matched.add(node.clientKey);
          let parent = node.parentClientKey;
          while (parent) {
            matched.add(parent);
            parent = nodes.find((n) => n.clientKey === parent)?.parentClientKey ?? null;
          }
        }
      }
    }
    const serverByKey = new Map<string, Record<string, any>>();
    for (const raw of treeData) {
      const collect = (list: Record<string, any>[]) => {
        for (const item of list) {
          serverByKey.set(String(item.clientKey), item);
          collect(item.children ?? []);
        }
      };
      collect([raw]);
    }

    const renderNode = (node: LocalNode): DataNode => {
      const itemNo = itemNos.get(node.clientKey) ?? '';
      const refChildrenRaw = serverByKey.get(node.clientKey)?.refChildren ?? [];
      const childNodes = childrenOf(nodes, node.clientKey);
      const issuesOf = mergedIssues.filter((i) => i.clientKey === node.clientKey);
      const title = (
        <Space size={6} style={{ fontSize: 13 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {itemNo || '—'}
          </Typography.Text>
          <Tag color={KIND_COLOR[node.nodeKind]} style={{ marginInlineEnd: 0 }}>
            {KIND_LABEL[node.nodeKind]}
          </Tag>
          {node.nodeKind === 'REF' ? (
            <span>
              <LinkOutlined style={{ color: '#722ed1' }} />{' '}
              <Typography.Text strong>{node.material?.name ?? '未命名部件'}</Typography.Text>{' '}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {node.material?.materialNo} ↗ {node.refInfo?.bomNo ?? '引用'}
                {node.refInfo?.hasNewer ? '（有新版）' : ''}
              </Typography.Text>
            </span>
          ) : node.materialId ? (
            <span>
              <Typography.Text strong>{node.material?.name ?? '未命名'}</Typography.Text>{' '}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {node.material?.materialNo}
                {node.material?.spec ? ` · ${node.material.spec}` : ''}
              </Typography.Text>
            </span>
          ) : (
            <Typography.Text type="danger">⚠ 未选物料</Typography.Text>
          )}
          <Typography.Text>
            ×{node.quantity}
            {node.unit ?? ''}
          </Typography.Text>
          {(node.material?.tags ?? []).slice(0, 3).map((t) => (
            <Tag key={t.tagCode} color={t.color || undefined} style={{ marginInlineEnd: 0 }}>
              {t.tagName}
            </Tag>
          ))}
          {issuesOf.some((i) => i.level === 'error') ? (
            <Tooltip title={issuesOf.filter((i) => i.level === 'error').map((i) => i.message).join('；')}>
              <WarningOutlined style={{ color: '#f5222d' }} />
            </Tooltip>
          ) : issuesOf.length > 0 ? (
            <Tooltip title={issuesOf.map((i) => i.message).join('；')}>
              <WarningOutlined style={{ color: '#faad14' }} />
            </Tooltip>
          ) : null}
        </Space>
      );

      const children: DataNode[] = childNodes.map(renderNode);
      if (node.nodeKind === 'REF') {
        for (const refChild of refChildrenRaw) {
          children.push({
            key: `ref:${node.clientKey}:${refChild.clientKey}`,
            selectable: false,
            disabled: true,
            title: (
              <Space size={6} style={{ fontSize: 12, color: '#8c8c8c' }}>
                <Tag style={{ marginInlineEnd: 0 }}>引用子件</Tag>
                <span>{refChild.material?.materialNo}</span>
                <span>{refChild.material?.name}</span>
                <span>
                  ×{refChild.quantity}
                  {refChild.unit ?? ''}
                </span>
              </Space>
            ),
          });
        }
      }
      return { key: node.clientKey, title, children: children.length ? children : undefined };
    };

    const roots = childrenOf(nodes, null).filter((n) => !keyword.trim() || matched.has(n.clientKey));
    return roots.map(renderNode);
  }, [nodes, itemNos, mergedIssues, treeData, keyword]);

  const displayTree = useMemo(() => buildTree(), [buildTree]);

  const expandTo = (level: 1 | 2 | 3) => {
    if (level === 3) {
      setExpandedKeys(nodes.map((n) => n.clientKey));
      return;
    }
    const keys: string[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const node of childrenOf(nodes, parent)) {
        if (depth < level) keys.push(node.clientKey);
        walk(node.clientKey, depth + 1);
      }
    };
    walk(null, 0);
    setExpandedKeys(keys);
  };

  const handleSave = async () => {
    const errors = localValidate(nodes).filter((i) => i.level === 'error');
    if (errors.length > 0) {
      setOverrideIssues(errors);
      setIssueOpen(true);
      message.error(`有 ${errors.length} 项必须修复后才能保存`);
      return;
    }
    const payload: BomTreeSaveNode[] = nodes.map((n) => {
      const kind = n.nodeKind === 'PART' && childrenOf(nodes, n.clientKey).length > 0 ? 'ASSEMBLY' : n.nodeKind;
      return {
        clientKey: n.clientKey,
        id: n.id,
        parentClientKey: n.parentClientKey,
        nodeKind: kind,
        materialId: n.materialId ?? null,
        refBomSchemeId: n.refBomSchemeId ?? null,
        refBomNodeId: n.refBomNodeId ?? null,
        quantity: n.quantity,
        unit: n.unit ?? null,
        sortOrder: n.sortOrder,
        sourceManufacturer: n.sourceManufacturer ?? null,
        remark: n.remark ?? null,
      };
    });
    setSaving(true);
    // 保存前先清掉旧的本地/服务端临时校验结果，保存成功后由服务端返回的新 issues 接管
    setOverrideIssues([]);
    try {
      const res = await saveBomTree(id, payload);
      const data = getApiData<Record<string, any>>(res);
      if (data) applyData(data);
      message.success('结构已保存');
    } catch (e: any) {
      const detail = e?.data as { issues?: LocalIssue[] } | undefined;
      if (detail?.issues) {
        setOverrideIssues(dedupeIssues([...normalizeServerIssues(detail.issues, nodes), ...localValidate(nodes)]));
        setIssueOpen(true);
      }
      message.error(getApiErrorMessage(e, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleValidate = async () => {
    setOverrideIssues([]);
    if (dirty) {
      // 含未保存修改时不能校验服务端旧数据（旧提示会残留）；先按当前本地结构即时校验
      setIssueOpen(true);
      message.info('含未保存修改：已按当前结构即时校验；保存时服务端会复核全部规则');
      return;
    }
    try {
      const res = await validateBomScheme(id, false);
      const data = getApiData<{ issues?: LocalIssue[] }>(res);
      setServerIssues(normalizeServerIssues(data?.issues ?? [], nodes));
      setIssueOpen(true);
    } catch (e) {
      message.error(getApiErrorMessage(e, '校验失败'));
    }
  };

  const handlePublish = async () => {
    if (dirty) {
      message.warning('请先保存结构，再发布');
      return;
    }
    try {
      await publishBomScheme(id);
      message.success('已发布');
      await load();
    } catch (e: any) {
      const detail = e?.data as { issues?: LocalIssue[] } | undefined;
      if (detail?.issues) {
        setOverrideIssues(dedupeIssues([...normalizeServerIssues(detail.issues, nodes), ...localValidate(nodes)]));
        setIssueOpen(true);
      }
      message.error(getApiErrorMessage(e, '发布失败'));
    }
  };

  const refreshRef = async () => {
    if (!selected || selected.nodeKind !== 'REF') return;
    try {
      const res = await refreshBomNodeRef(id, { nodeId: selected.id ?? selected.clientKey });
      const data = getApiData<Record<string, any>>(res);
      message.success(`引用已更新到 ${data?.to?.bomNo ?? ''} v${data?.to?.version ?? ''}`);
      await load();
    } catch (e) {
      message.error(getApiErrorMessage(e, '更新引用失败'));
    }
  };

  const promote = () => {
    if (!selected || readonly) return;
    if (selected.nodeKind === 'REF') return;
    if (childrenOf(nodes, selected.clientKey).length === 0) {
      message.warning('该节点没有子件，无需提升为部件方案');
      return;
    }
    modal.confirm({
      title: '提升为独立部件方案？',
      content:
        '将把该节点及其子树复制成一个新的 BOM 方案（编制中），原节点改为「引用部件」。适合需要在多个方案里独立维护的部件。',
      okText: '提升',
      onOk: async () => {
        try {
          await saveBomTree(
            id,
            nodes.map((n) => ({
              clientKey: n.clientKey,
              id: n.id,
              parentClientKey: n.parentClientKey,
              nodeKind: n.nodeKind,
              materialId: n.materialId ?? null,
              refBomSchemeId: n.refBomSchemeId ?? null,
              refBomNodeId: n.refBomNodeId ?? null,
              quantity: n.quantity,
              unit: n.unit ?? null,
              sortOrder: n.sortOrder,
              sourceManufacturer: n.sourceManufacturer ?? null,
              remark: n.remark ?? null,
            })),
          );
          const res = await promoteBomNode(id, { nodeId: selected.clientKey });
          const data = getApiData<Record<string, any>>(res);
          message.success(`已提升为 ${data?.promoted?.bomNo ?? '部件方案'}`);
          await load();
        } catch (e) {
          message.error(getApiErrorMessage(e, '提升失败'));
        }
      },
    });
  };

  const exportCsv = () => {
    const header = ['项号', '层级', '物料编码', '名称', '规格', '单位', '用量', '总用量', '类型', '标签', '来源', '备注'];
    const lines = flatRows.map((r) =>
      [
        r.itemNo,
        String(r.depth),
        r.materialNo ?? '',
        r.name ?? '',
        r.spec ?? '',
        r.unit ?? '',
        String(r.qtyPerUnit),
        String(r.totalQty),
        KIND_LABEL[r.nodeKind] ?? r.nodeKind,
        (r.tags ?? []).join('/'),
        r.refBomNo ?? '本方案',
        r.remark ?? '',
      ]
        .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
        .join(','),
    );
    const csv = `\uFEFF${[header.join(','), ...lines].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${scheme?.bomNo ?? 'BOM'}-v${scheme?.version ?? 1}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const issueForSelected = selected
    ? mergedIssues.filter((i) => i.clientKey === selected.clientKey)
    : [];

  return (
    <FixHeaderPage
      title={
        <PageContainerTitleWithBack
          title={`BOM 结构 · ${scheme?.bomNo ?? ''} ${scheme?.name ?? scheme?.productModel ?? ''}`}
          backTo="/craft/bom"
        />
      }
      subTitle={
        <Space>
          <span>{scheme?.productModel}</span>
          <span>v{scheme?.version ?? '-'}</span>
          <VersionStatusTag status={scheme?.versionStatus} />
          {readonly && <Typography.Text type="secondary">只读（已发布/作废须升版后编辑）</Typography.Text>}
          {dirty && <Tag color="orange">未保存</Tag>}
        </Space>
      }
      extra={
        <Space>
          <Button
            icon={<CheckCircleOutlined />}
            onClick={() => void handleValidate()}
            loading={loading}
          >
            校验
            {errorCount > 0 ? (
              <Tag color="red" style={{ marginInlineStart: 4 }}>
                {errorCount}
              </Tag>
            ) : warnCount > 0 ? (
              <Tag color="gold" style={{ marginInlineStart: 4 }}>
                {warnCount}
              </Tag>
            ) : null}
          </Button>
          {!readonly && (
            <Button type="primary" loading={saving || loading} onClick={() => void handleSave()}>
              保存结构
            </Button>
          )}
          <VersionActions
            status={scheme?.versionStatus}
            loading={saving}
            onPublish={() => void handlePublish()}
            onObsolete={async () => {
              try {
                await obsoleteBomScheme(id);
                message.success('已作废');
                await load();
              } catch (e) {
                message.error(getApiErrorMessage(e, '作废失败'));
              }
            }}
            onRevise={async () => {
              try {
                const res = await reviseBomScheme(id);
                const data = getApiData<{ scheme?: { id?: string } }>(res);
                message.success('已升版');
                if (data?.scheme?.id) navigate(`/craft/bom/${data.scheme.id}/edit`);
              } catch (e) {
                message.error(getApiErrorMessage(e, '升版失败'));
              }
            }}
          />
        </Space>
      }
    >
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
        <Card
          size="small"
          title="产品结构树"
          extra={
            <Space wrap>
              {!readonly && (
                <>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => addNode('PART')}>
                    添加零件
                  </Button>
                  <Button size="small" icon={<ApartmentOutlined />} onClick={() => addNode('ASSEMBLY')}>
                    添加部件
                  </Button>
                  <Button size="small" icon={<LinkOutlined />} onClick={() => setRefOpen(true)}>
                    引用部件
                  </Button>
                  <Button size="small" icon={<BlockOutlined />} onClick={() => setPasteOpen(true)}>
                    批量粘贴
                  </Button>
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={!selected}
                    onClick={removeSelected}
                  >
                    删除
                  </Button>
                </>
              )}
              <Select
                size="small"
                value={undefined}
                placeholder="展开"
                style={{ width: 96 }}
                options={[
                  { value: '1', label: '展开 1 层' },
                  { value: '2', label: '展开 2 层' },
                  { value: '3', label: '全部展开' },
                ]}
                onChange={(v) => expandTo(Number(v) as 1 | 2 | 3)}
              />
              <Button size="small" icon={<UpOutlined />} onClick={() => setExpandedKeys([])}>
                折叠
              </Button>
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索编码/名称/项号"
                style={{ width: 200 }}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </Space>
          }
          loading={loading}
        >
          {displayTree.length ? (
            <Tree
              blockNode
              showLine
              draggable={!readonly}
              onDrop={onDrop}
              treeData={displayTree}
              expandedKeys={expandedKeys}
              onExpand={(keys) => setExpandedKeys(keys as string[])}
              selectedKeys={selectedKey ? [selectedKey] : []}
              onSelect={(keys) => {
                const key = String(keys[0] ?? '');
                if (key && !key.startsWith('ref:')) setSelectedKey(key);
              }}
              style={{ maxHeight: 300, overflow: 'auto' }}
            />
          ) : (
            <Empty description="暂无节点">
              {!readonly && (
                <Button type="primary" onClick={() => addNode('ASSEMBLY')}>
                  添加根节点
                </Button>
              )}
            </Empty>
          )}
        </Card>

        <Card
          size="small"
          title={selected ? `节点属性 · ${itemNos.get(selected.clientKey) ?? ''}` : '节点属性'}
          extra={
            selected?.nodeKind === 'REF' && selected.refInfo?.hasNewer ? (
              <Button size="small" type="link" onClick={() => void refreshRef()}>
                更新到最新版本
              </Button>
            ) : !readonly && selected && selected.nodeKind !== 'REF' && childrenOf(nodes, selected.clientKey).length > 0 ? (
              <Button size="small" type="link" onClick={promote}>
                提升为部件方案
              </Button>
            ) : null
          }
        >
          {selected ? (
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              {selected.nodeKind === 'REF' ? (
                <Alert
                  type="info"
                  showIcon
                  message={
                    <Space direction="vertical" size={2}>
                      <span>
                        引用方案：{selected.refInfo?.bomNo} {selected.refInfo?.schemeName} v
                        {selected.refInfo?.version ?? '-'}（{selected.refInfo?.versionStatus}）
                      </span>
                      <span>
                        被引用物料：{selected.material?.materialNo} {selected.material?.name}
                      </span>
                    </Space>
                  }
                />
              ) : (
                <>
                  <Space size={8} wrap>
                    <Typography.Text type="secondary">节点种类</Typography.Text>
                    <Radio.Group
                      size="small"
                      disabled={readonly}
                      value={selected.nodeKind}
                      onChange={(e) => updateNode(selected.clientKey, { nodeKind: e.target.value })}
                      options={[
                        {
                          label: '零件',
                          value: 'PART',
                          // 有子件的节点只能是「部件」，避免保存时被服务端按部件处理后刷新种类跳变
                          disabled: childrenOf(nodes, selected.clientKey).length > 0,
                        },
                        { label: '部件', value: 'ASSEMBLY' },
                      ]}
                      optionType="button"
                    />
                  </Space>
                  <div>
                    <Typography.Text type="secondary">物料</Typography.Text>
                    <MaterialPicker
                      value={selected.materialId ?? undefined}
                      disabled={readonly}
                      fallbackLabel={selected.material?.materialNo ?? undefined}
                      onChange={(val, opt) => {
                        updateNode(selected.clientKey, {
                          materialId: val ?? null,
                          material: opt
                            ? {
                                materialNo: opt.materialNo,
                                name: opt.name,
                                spec: opt.spec,
                                unit: opt.unit,
                                tags: opt.tags,
                                role: opt.role,
                                enabled: opt.enabled,
                              }
                            : null,
                          unit: selected.unit ?? opt?.unit ?? '件',
                        });
                      }}
                    />
                  </div>
                </>
              )}
              <Space size={8} wrap>
                <span>
                  <Typography.Text type="secondary">用量 </Typography.Text>
                  <InputNumber
                    size="small"
                    min={0.0001}
                    step={1}
                    disabled={readonly}
                    value={selected.quantity}
                    onChange={(v) => updateNode(selected.clientKey, { quantity: Number(v) || 0 })}
                    style={{ width: 100 }}
                  />
                </span>
                <span>
                  <Typography.Text type="secondary">单位 </Typography.Text>
                  <Input
                    size="small"
                    disabled={readonly}
                    value={selected.unit ?? ''}
                    onChange={(e) => updateNode(selected.clientKey, { unit: e.target.value })}
                    style={{ width: 80 }}
                  />
                </span>
                <span>
                  <Typography.Text type="secondary">项号 </Typography.Text>
                  <Tag>{itemNos.get(selected.clientKey) ?? '—'}</Tag>
                </span>
              </Space>
              <div>
                <Typography.Text type="secondary">物料标签</Typography.Text>
                <div style={{ marginTop: 4 }}>
                  {(selected.material?.tags ?? []).length > 0 ? (
                    <Space size={4} wrap>
                      {(selected.material?.tags ?? []).map((t) => (
                        <Tag key={t.tagCode} color={t.color || undefined}>
                          {t.tagName}
                        </Tag>
                      ))}
                      {selected.materialId ? (
                        <Link to={`/master/materials/${selected.materialId}`} target="_blank">
                          物料详情
                        </Link>
                      ) : null}
                    </Space>
                  ) : (
                    <Typography.Text type="secondary">未选物料或物料未打标签</Typography.Text>
                  )}
                </div>
              </div>
              <Space size={8} style={{ width: '100%' }}>
                <span style={{ flex: 1 }}>
                  <Typography.Text type="secondary">生产单位覆盖 </Typography.Text>
                  <Input
                    size="small"
                    disabled={readonly}
                    placeholder="留空=继承物料"
                    value={selected.sourceManufacturer ?? ''}
                    onChange={(e) =>
                      updateNode(selected.clientKey, { sourceManufacturer: e.target.value || null })
                    }
                  />
                </span>
              </Space>
              <div>
                <Typography.Text type="secondary">备注</Typography.Text>
                <Input.TextArea
                  size="small"
                  rows={2}
                  disabled={readonly}
                  value={selected.remark ?? ''}
                  onChange={(e) => updateNode(selected.clientKey, { remark: e.target.value || null })}
                />
              </div>
              {issueForSelected.length > 0 && (
                <Alert
                  type={issueForSelected.some((i) => i.level === 'error') ? 'error' : 'warning'}
                  showIcon
                  message={issueForSelected.map((i) => i.message).join('；')}
                />
              )}
              {selected.nodeKind === 'PART' && childrenOf(nodes, selected.clientKey).length > 0 && (
                <Typography.Text type="warning">
                  该节点有子件，保存时会按「部件」处理。
                </Typography.Text>
              )}
            </Space>
          ) : (
            <Typography.Text type="secondary">请选择左侧节点</Typography.Text>
          )}
        </Card>

        <Card
          size="small"
          title={
            <Space>
              明细清单
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                共 {flatRows.length} 行{dirty ? '（含未保存修改，引用子件按整件计）' : ''}
              </Typography.Text>
            </Space>
          }
          extra={
            <Button size="small" icon={<CloudDownloadOutlined />} onClick={exportCsv}>
              导出 CSV
            </Button>
          }
        >
          <Table<Record<string, any>>
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={flatRows}
            scroll={{ y: 260, x: 1100 }}
            columns={[
              { title: '项号', dataIndex: 'itemNo', width: 90 },
              {
                title: '层级',
                dataIndex: 'depth',
                width: 70,
                render: (v: number) => `L${v}`,
              },
              {
                title: '物料编码',
                dataIndex: 'materialNo',
                width: 180,
                render: (v, r) => (
                  <Space size={4}>
                    <Typography.Text code>{v ?? '—'}</Typography.Text>
                    {r.nodeKind === 'REF' ? <Tag color="purple">引用</Tag> : null}
                  </Space>
                ),
              },
              { title: '名称', dataIndex: 'name', width: 200, ellipsis: true },
              { title: '规格', dataIndex: 'spec', width: 120, ellipsis: true },
              { title: '单位', dataIndex: 'unit', width: 70 },
              { title: '用量', dataIndex: 'qtyPerUnit', width: 80 },
              { title: '总用量', dataIndex: 'totalQty', width: 90 },
              {
                title: '标签',
                dataIndex: 'tags',
                width: 180,
                render: (v: string[]) => (v ?? []).join(' / ') || '—',
              },
              {
                title: '来源',
                dataIndex: 'refBomNo',
                width: 170,
                render: (v) => v || '本方案',
              },
            ]}
          />
        </Card>
      </div>

      <RefPickerModal open={refOpen} onClose={() => setRefOpen(false)} onPick={addRef} />
      <PasteModal
        open={pasteOpen}
        parentLabel={
          selected
            ? `${itemNos.get(selected.clientKey) ?? ''} ${selected.material?.name ?? ''}`.trim()
            : '根节点'
        }
        onClose={() => setPasteOpen(false)}
        onConfirm={addPasted}
      />
      <Drawer
        title={`校验结果（错误 ${mergedIssues.filter((i) => i.level === 'error').length} · 提示 ${
          mergedIssues.filter((i) => i.level === 'warn').length
        }）`}
        width={520}
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
      >
        <List
          size="small"
          dataSource={mergedIssues}
          locale={{ emptyText: '没有发现问题' }}
          renderItem={(item) => (
            <List.Item
              actions={
                item.clientKey
                  ? [
                      <Button
                        key="locate"
                        size="small"
                        type="link"
                        icon={<DownOutlined />}
                        onClick={() => {
                          setSelectedKey(item.clientKey ?? null);
                          setExpandedKeys((prev) => [...new Set([...prev, item.clientKey!])]);
                          setIssueOpen(false);
                        }}
                      >
                        定位
                      </Button>,
                    ]
                  : []
              }
            >
              <Space direction="vertical" size={0}>
                <Tag color={item.level === 'error' ? 'red' : 'gold'}>
                  {item.level === 'error' ? '阻断' : '提示'}
                </Tag>
                <span>{item.message}</span>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {item.code}
                </Typography.Text>
              </Space>
            </List.Item>
          )}
        />
      </Drawer>
    </FixHeaderPage>
  );
}
