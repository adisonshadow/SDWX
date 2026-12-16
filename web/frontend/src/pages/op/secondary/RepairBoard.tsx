/**
 * RepairBoard — 修理副屏：零件来自工卡，处置写入 BFF。
 */
import { useCallback, useEffect, useMemo, useState, type Key } from 'react';
import { Table, Button, Modal, Form, Select, Input, Tag, Space, App, Typography } from 'antd';
import type { ColumnsType, TableProps } from 'antd/es/table';
import { useOPHeader } from '../../../layout/OPHeaderContext';
import { useOpCardHeaderActions } from '../../../hooks/useOpCardHeaderActions';
import {
  createOutsource,
  createRepairRecord,
  createScrap,
  fetchRepairOptions,
  fetchWorkCardParts,
  updatePart,
} from '../../../api/opApi';
import {
  DISPOSAL_RESULT_LABELS,
  type DisposalResult,
  type WorkCardPart,
} from '@fmms/shared';

const { TextArea } = Input;
const { Text, Paragraph } = Typography;

type ActionType = 'repair' | 'outsource' | 'scrap';

type PartRow = WorkCardPart & { key: string };

function rowOf(part: WorkCardPart, index: number): PartRow {
  return { ...part, key: part.id ?? `${part.part_code}-${index}` };
}

/** 多选/手输值统一转成去重后的字符串数组 */
function listOf(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
}

function disposalTagColor(result?: DisposalResult | string): string {
  switch (result) {
    case 'repair':
      return 'processing';
    case 'outsource':
      return 'blue';
    case 'scrap':
      return 'error';
    case 'qualified':
      return 'success';
    default:
      return 'default';
  }
}

function disposalLabel(result?: DisposalResult | string): string {
  if (!result) return '待处置';
  return DISPOSAL_RESULT_LABELS[result as DisposalResult] ?? result;
}

export default function RepairBoard({ cardId }: { cardId: string }) {
  const { message } = App.useApp();
  const { rightButtons, agvModal } = useOpCardHeaderActions(cardId);
  useOPHeader({ title: '修理处置工作台', rightButtons });

  const [parts, setParts] = useState<PartRow[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);
  const [action, setAction] = useState<ActionType | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [repairForm] = Form.useForm();
  const [scrapForm] = Form.useForm();
  const [repairOptions, setRepairOptions] = useState<{ methods: string[]; equipment_toolings: string[] }>({
    methods: [],
    equipment_toolings: [],
  });
  const [repairOptionsLoading, setRepairOptionsLoading] = useState(false);

  const load = useCallback(() => {
    fetchWorkCardParts(cardId)
      .then((res) => {
        setParts(res.items.map(rowOf));
        setSelectedKeys([]);
      })
      .catch((e: Error) => {
        setParts([]);
        message.error(e.message);
      });
  }, [cardId, message]);

  useEffect(() => {
    load();
  }, [load]);

  // 选项来自 IPS「基础配置 → 维修资源」；失败不阻塞，仍可手输添加
  useEffect(() => {
    let cancelled = false;
    setRepairOptionsLoading(true);
    fetchRepairOptions()
      .then((res) => {
        if (cancelled) return;
        setRepairOptions({
          methods: Array.isArray(res.methods) ? res.methods : [],
          equipment_toolings: Array.isArray(res.equipment_toolings)
            ? res.equipment_toolings
            : [],
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setRepairOptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedParts = useMemo(
    () => parts.filter((p) => selectedKeys.includes(p.key)),
    [parts, selectedKeys],
  );

  const columns = useMemo<ColumnsType<PartRow>>(
    () => [
      { title: '零件编号', dataIndex: 'part_code', width: '16%' },
      { title: '零件名称', dataIndex: 'part_name', width: '16%' },
      {
        title: '数量',
        dataIndex: 'quantity',
        width: '8%',
        align: 'center',
      },
      {
        title: '不合格原因',
        dataIndex: 'disposal_remark',
        width: '28%',
        ellipsis: true,
        render: (v?: string) => v || '-',
      },
      {
        title: '建议处置',
        dataIndex: 'suggested_disposal',
        width: '12%',
        align: 'center',
        render: (v?: string) => (v ? <Tag>{v}</Tag> : '-'),
      },
      {
        title: '执行结果',
        dataIndex: 'disposal_result',
        width: '12%',
        align: 'center',
        render: (v?: DisposalResult) => (
          <Tag color={disposalTagColor(v)}>{disposalLabel(v)}</Tag>
        ),
      },
    ],
    [],
  );

  const rowSelection: TableProps<PartRow>['rowSelection'] = {
    selectedRowKeys: selectedKeys,
    onChange: (keys) => setSelectedKeys(keys),
    getCheckboxProps: (record) => ({
      disabled: !!record.disposal_result,
      name: record.part_code,
    }),
  };

  const openAction = (type: ActionType) => {
    if (selectedParts.length === 0) {
      message.warning('请先勾选零件');
      return;
    }
    if (type === 'repair') repairForm.resetFields();
    if (type === 'scrap') scrapForm.resetFields();
    setAction(type);
  };

  const closeAction = () => {
    setAction(null);
    repairForm.resetFields();
    scrapForm.resetFields();
  };

  const markDone = async (result: DisposalResult) => {
    await Promise.all(
      selectedParts
        .filter((part) => part.id)
        .map((part) => updatePart(part.id as string, { status: 'done', disposal_result: result })),
    );
    await load();
    setSelectedKeys([]);
  };

  const handleRepairOk = async () => {
    try {
      const v = await repairForm.validateFields();
      const methods = listOf(v.methods);
      const equipmentToolings = listOf(v.equipment_toolings);
      const methodText = methods.join('、');
      const equipmentText = equipmentToolings.join('、');
      // EADAF RepairRecord 字段长度：repairMethod 64、equipmentTooling 256
      if (methodText.length > 64) {
        throw new Error('修理方法合计最多 64 个字符，请减少选择');
      }
      if (equipmentText.length > 256) {
        throw new Error('修理设备/工装合计最多 256 个字符，请减少选择');
      }
      setSubmitting(true);
      await Promise.all(
        selectedParts.map((part) =>
          createRepairRecord({
            method: methodText,
            equipment: equipmentText || undefined,
            process: v.process,
            conclusion: v.conclusion,
            defect_description: v.defect_description,
            work_card_id: cardId,
            part_id: part.id,
          }),
        ),
      );
      await markDone('repair');
      message.success(`已对 ${selectedParts.length} 个零件登记修理`);
      closeAction();
    } catch (e) {
      if (!(e as { errorFields?: unknown }).errorFields) {
        message.error((e as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOutsourceOk = async () => {
    setSubmitting(true);
    try {
      const orders = await createOutsource({
        source_card_id: cardId,
        part_codes: selectedParts.map((part) => part.part_code),
        part_name: selectedParts.map((part) => part.part_name).join('、'),
        quantity: selectedParts.reduce((sum, part) => sum + (part.quantity ?? 0), 0),
      });
      await markDone('outsource');
      const orderNo = Array.isArray(orders) ? orders[0]?.order_no : orders.order_no;
      message.success(`已生成委托单 ${orderNo ?? ''}，共 ${selectedParts.length} 个零件`);
      closeAction();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleScrapOk = async () => {
    try {
      const v = await scrapForm.validateFields();
      setSubmitting(true);
      await createScrap({
        card_id: cardId,
        work_card_id: cardId,
        items: selectedParts.map((part) => ({
          part_code: part.part_code,
          part_name: part.part_name,
          part_id: part.id,
          quantity: part.quantity,
          reason: v.reason,
          scrap_reason: v.reason,
        })),
      });
      await markDone('scrap');
      message.success(`已对 ${selectedParts.length} 个零件登记报废`);
      closeAction();
    } catch (e) {
      if (!(e as { errorFields?: unknown }).errorFields) {
        message.error((e as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const selectedSummary = selectedParts
    .map((p) => `${p.part_name}（${p.part_code}）×${p.quantity}`)
    .join('、');

  const pendingCount = parts.filter((p) => !p.disposal_result).length;

  return (
    <>
      <div className="op-body">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 16,
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: 'var(--op-text-secondary)', fontSize: 'var(--op-font-base)' }}>
            已选 {selectedKeys.length} 件 ·{' '}
            {pendingCount > 0 ? (
              `待处置 ${pendingCount} 件`
            ) : (
              <span style={{ color: 'var(--op-status-qualified)', fontWeight: 600 }}>全部已处置</span>
            )}
          </span>
          <Space wrap>
            <Button type="primary" size="large" onClick={() => openAction('repair')}>
              修理
            </Button>
            <Button size="large" onClick={() => openAction('outsource')}>
              委外
            </Button>
            <Button size="large" onClick={() => openAction('scrap')}>
              报废
            </Button>
          </Space>
        </div>

        <Table<PartRow>
          rowKey="key"
          size="middle"
          columns={columns}
          dataSource={parts}
          rowSelection={rowSelection}
          pagination={false}
          scroll={{ x: true }}
        />
      </div>

      {/* 修理 */}
      <Modal
        title="修理执行"
        open={action === 'repair'}
        onCancel={closeAction}
        onOk={() => void handleRepairOk()}
        confirmLoading={submitting}
        okText="确认修理"
        destroyOnHidden
        width={560}
      >
        <Paragraph type="secondary" style={{ marginBottom: 16 }}>
          已选零件：{selectedSummary}
        </Paragraph>
        <Form form={repairForm} layout="vertical">
          <Form.Item
            label="修理方法"
            name="methods"
            rules={[
              {
                validator: (_, value) =>
                  listOf(value).length
                    ? Promise.resolve()
                    : Promise.reject(new Error('请选择修理方法')),
              },
            ]}
            extra="可多选；也可直接输入后回车添加，支持逗号/顿号分隔多项"
          >
            <Select
              mode="tags"
              size="large"
              placeholder="选择或输入修理方法"
              loading={repairOptionsLoading}
              tokenSeparators={[',', '，', '、']}
              allowClear
              options={repairOptions.methods.map((name) => ({ value: name, label: name }))}
            />
          </Form.Item>
          <Form.Item
            label="修理设备/工装"
            name="equipment_toolings"
            extra="可多选；也可直接输入后回车添加"
          >
            <Select
              mode="tags"
              size="large"
              placeholder="选择或输入设备/工装"
              loading={repairOptionsLoading}
              tokenSeparators={[',', '，', '、']}
              allowClear
              options={repairOptions.equipment_toolings.map((name) => ({ value: name, label: name }))}
            />
          </Form.Item>
          <Form.Item label="故障/缺陷描述" name="defect_description">
            <TextArea rows={2} />
          </Form.Item>
          <Form.Item label="修理过程" name="process">
            <TextArea rows={3} />
          </Form.Item>
          <Form.Item label="修理结论" name="conclusion">
            <TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 委外：仅确认表述 */}
      <Modal
        title="委外确认"
        open={action === 'outsource'}
        onCancel={closeAction}
        onOk={handleOutsourceOk}
        confirmLoading={submitting}
        okText="确认委外"
        destroyOnHidden
        width={520}
      >
        <Paragraph>
          即将对以下零件执行委外处置。系统将生成唯一委托单编码，并按委外方拆分打印预览（委外系统物理隔离，需人工持纸质单录入）。
        </Paragraph>
        <Paragraph>
          <Text strong>已选零件：</Text>
          {selectedSummary}
        </Paragraph>
        <Paragraph type="secondary" style={{ marginBottom: 0 }}>
          确认后零件执行结果将标记为「委外」。
        </Paragraph>
      </Modal>

      {/* 报废 */}
      <Modal
        title="报废登记"
        open={action === 'scrap'}
        onCancel={closeAction}
        onOk={() => void handleScrapOk()}
        confirmLoading={submitting}
        okText="确认报废"
        okButtonProps={{ danger: true }}
        destroyOnHidden
        width={520}
      >
        <Paragraph type="secondary" style={{ marginBottom: 16 }}>
          已选零件：{selectedSummary}
        </Paragraph>
        <Form form={scrapForm} layout="vertical">
          <Form.Item label="报废原因" name="reason">
            <TextArea rows={3} placeholder="可选填备注，如寿命到期、不可修复、只换不修等" />
          </Form.Item>
        </Form>
      </Modal>

      {agvModal}
    </>
  );
}
