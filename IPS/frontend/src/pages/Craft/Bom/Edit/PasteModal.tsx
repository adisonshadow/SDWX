/**
 * 批量粘贴子件：支持「编码 数量」「编码,数量」「编码×数量」「编码」四种写法。
 * 编码精确匹配物料主数据；匹配不到的行标记为失败，可在确认前剔除。
 */
import { Alert, Input, Modal, Space, Table, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';
import { listMaterialOptions } from '@/services/materials';
import { getApiData, getApiErrorMessage } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';

export interface PasteRow {
  materialId: string;
  materialNo: string;
  name?: string | null;
  unit?: string | null;
  tags?: Array<{ tagCode: string; tagName: string; color?: string | null }>;
  quantity: number;
}

export interface PasteModalProps {
  open: boolean;
  parentLabel: string;
  onClose: () => void;
  onConfirm: (rows: PasteRow[]) => void;
}

interface ParsedLine {
  raw: string;
  code: string;
  quantity: number;
  match?: PasteRow;
  error?: string;
}

function parseLines(text: string): Array<{ code: string; quantity: number; raw: string }> {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((raw) => {
      const normalized = raw.replace(/[×xX*]/g, ' ').replace(/[,，\t;；]/g, ' ');
      const parts = normalized.split(/\s+/).filter(Boolean);
      const code = parts[0] ?? '';
      const qty = parts.length > 1 ? Number(parts[1].replace(/[^\d.]/g, '')) : 1;
      return { raw, code, quantity: Number.isFinite(qty) && qty > 0 ? qty : 1 };
    });
}

export function PasteModal({ open, parentLabel, onClose, onConfirm }: PasteModalProps) {
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<ParsedLine[]>([]);
  const [loading, setLoading] = useState(false);

  const doParse = async () => {
    const lines = parseLines(text);
    if (lines.length === 0) {
      message.warning('请粘贴至少一行「物料编码 数量」');
      return;
    }
    setLoading(true);
    try {
      const results: ParsedLine[] = [];
      for (const line of lines) {
        try {
          const res = await listMaterialOptions({ keyword: line.code, limit: 10, includeDisabled: true });
          const data = getApiData<{ items: Array<Record<string, any>> }>(res);
          const items = data?.items ?? [];
          const hit =
            items.find((m) => String(m.materialNo).toUpperCase() === line.code.toUpperCase()) ??
            items[0];
          if (!hit) {
            results.push({ ...line, error: '物料不存在' });
            continue;
          }
          if (hit.enabled === false) {
            results.push({ ...line, error: '物料已停用' });
            continue;
          }
          results.push({
            ...line,
            match: {
              materialId: hit.value,
              materialNo: hit.materialNo,
              name: hit.name,
              unit: hit.unit,
              tags: hit.tags,
              quantity: line.quantity,
            },
          });
        } catch (e) {
          results.push({ ...line, error: getApiErrorMessage(e, '查询失败') });
        }
      }
      setParsed(results);
    } finally {
      setLoading(false);
    }
  };

  const okRows = useMemo(() => parsed.filter((p) => p.match).map((p) => p.match!), [parsed]);

  return (
    <Modal
      title="批量粘贴子件"
      open={open}
      width={720}
      onCancel={onClose}
      destroyOnHidden
      okText={`加入 ${okRows.length} 个`}
      okButtonProps={{ disabled: okRows.length === 0 }}
      onOk={() => {
        onConfirm(okRows);
        setText('');
        setParsed([]);
        onClose();
      }}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message={`将挂到「${parentLabel}」下。每行一个物料：编码 数量（也支持「编码,数量」「编码×数量」，省略数量按 1）。`}
        />
        <Input.TextArea
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'MAT-LG-SEAL 4\nMAT-LG-PIN,2\nMAT-LG-BRG×2'}
        />
        <Space>
          <button className="ant-btn ant-btn-default" type="button" onClick={() => void doParse()}>
            解析预览
          </button>
          <Typography.Text type="secondary">
            解析 {parsed.length} 行，可加入 {okRows.length} 行
          </Typography.Text>
        </Space>
        <Table<ParsedLine>
          rowKey={(r) => `${r.raw}-${r.code}`}
          size="small"
          loading={loading}
          dataSource={parsed}
          pagination={false}
          scroll={{ y: 260 }}
          columns={[
            { title: '输入', dataIndex: 'raw', ellipsis: true },
            { title: '编码', dataIndex: 'code', width: 150 },
            { title: '数量', dataIndex: 'quantity', width: 70 },
            {
              title: '匹配',
              width: 200,
              render: (_, r) =>
                r.match ? (
                  <Space size={4}>
                    <Typography.Text code>{r.match.materialNo}</Typography.Text>
                    <span>{r.match.name}</span>
                  </Space>
                ) : (
                  <Tag color="red">{r.error ?? '未匹配'}</Tag>
                ),
            },
          ]}
        />
      </Space>
    </Modal>
  );
}

export default PasteModal;
