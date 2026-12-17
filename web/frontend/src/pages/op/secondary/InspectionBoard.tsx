/**
 * InspectionBoard — 故检副屏：检测执行 + 不合格处置分类
 *
 * - 检测页：按设备分组检测表 + 判异 + 采集
 * - 有合格/不合格判定后，header「AGV」前出现「处置」按钮
 * - 处置页：列出已判定项，三类分类 + 底部流转条码（可返回检测页）
 */
import { useEffect, useState, useMemo, useCallback } from 'react';
import { Spin, Empty, Button, InputNumber, Space, App, Radio, Tooltip, Typography } from 'antd';
import { ApiOutlined, CheckCircleOutlined, CopyOutlined, PartitionOutlined, WarningOutlined } from '@ant-design/icons';
import { useOPHeader } from '../../../layout/OPHeaderContext';
import {
  fetchInspectionItems,
  fetchMeasuringTools,
  saveInspectionResult,
  fetchWorkCardDetail,
  submitWorkCard,
  createMeasurementTask,
} from '../../../api/opApi';
import PhotoPreview from '../../../components/PhotoPreview';
import { useLocalConfig } from '../../../hooks/useLocalConfig';
import { useOpContext } from '../../../layout/OPContext';
import { useOpWs } from '../../../hooks/useOpWs';
import { useOpCardHeaderActions } from '../../../hooks/useOpCardHeaderActions';
import InspectionDisposal from './InspectionDisposal';
import type {
  InspectionItem,
  InspectionImage,
  InspectionResultData,
  InspectionResultItem,
  InspectionResult as ResultType,
  MeasuringTool,
  WorkStep,
} from '@fmms/shared';
import type { OPHeaderButton } from '../../../components/OPHeader';

type ViewMode = 'inspect' | 'disposal';

const { Text } = Typography;

/** 图片类采集项：不显示数字测量值，展示回调照片 + 描述 */
const IMAGE_ITEM_CODES = new Set(['photo', 'snapshot']);
/** 布尔类采集项：由设备/操作员判定，不显示数字测量值 */
const BOOL_ITEM_CODES = new Set(['qualified']);
/** 文本类采集项 */
const TEXT_ITEM_CODES = new Set(['barcode']);
/** measurement-exe 当前实际支持的设备类型（数字千分尺尚未接入，先不显示去测量） */
const SUPPORTED_EXE_DEVICE_TYPES = new Set([
  'handheld_cmm',
  'deflection_gauge',
  'camera',
  'endoscope',
  'barcode',
]);
const TOOL_STATUS_LABELS: Record<string, string> = {
  online: '在用',
  normal: '在用',
  pending_calibration: '待校准',
  offline: '故障',
  fault: '故障',
};
const TOOL_DEVICE_LABELS: Record<string, string> = {
  'ME-CAM-01': '拍照相机',
  'ME-ENDO-01': '内窥镜',
  'ME-CMM-01': '手持式三坐标',
  'ME-MIC-01': '数显千分尺',
  'MT-MIC-01': '数显千分尺',
  'ME-DEFL-01': '挠度工装测量仪',
  'ME-BAR-01': '条码扫描枪',
};

interface InspectGroup {
  key: string;
  toolCode: string;
  partCode?: string;
  items: InspectionItem[];
}

/** 分节标题左侧的零件信息 */
interface PartBadge {
  name: string;
  model: string;
  code: string;
}

/** 零部件实例编码只露前 3 位 + … + 末尾 2 位 */
function shortenCode(code: string): string {
  if (code.length <= 5) return code;
  return `${code.slice(0, 3)}…${code.slice(-2)}`;
}

export default function InspectionBoard({ cardId }: { cardId: string }) {
  const { message } = App.useApp();
  const { config } = useLocalConfig();
  const { selectedStepId } = useOpContext();
  const [view, setView] = useState<ViewMode>('inspect');
  const [items, setItems] = useState<InspectionItem[]>([]);
  const [workSteps, setWorkSteps] = useState<WorkStep[]>([]);
  const [loading, setLoading] = useState(true);
  const [values, setValues] = useState<Record<string, number | undefined>>({});
  const [textValues, setTextValues] = useState<Record<string, string | undefined>>({});
  const [results, setResults] = useState<Record<string, ResultType>>({});
  const [saving, setSaving] = useState(false);
  const [imageUrls, setImageUrls] = useState<Record<string, InspectionImage[]>>({});
  const [tools, setTools] = useState<Record<string, MeasuringTool>>({});
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [dispatchingCode, setDispatchingCode] = useState<string | null>(null);
  const [sentTasks, setSentTasks] = useState<Record<string, string>>({});
  /** part_code → 分节标题用的零件序号 / 名称 / 实例编码 */
  const [partBadges, setPartBadges] = useState<Record<string, PartBadge>>({});

  // 订阅按工位（不是工卡）：BFF 的采集帧广播按 station_code 过滤
  useOpWs(config?.selected_station_code, (msg) => {
    if (msg.type !== 'collect.frame') return;
    const payload = msg.payload as {
      tool_code?: string;
      item_code?: string;
      raw?: string;
      device_type?: string;
      work_card_id?: string;
      results?: Array<{ item_code?: string; name?: string; value?: unknown; image_count?: number }>;
    };
    // 只回填本工卡的结果（BFF 是全局广播）
    if (payload.work_card_id && payload.work_card_id !== cardId) return;
    // measurement-exe 回调的结构化结果：直接回填检测表
    if (Array.isArray(payload.results)) {
      let filled = 0;
      let needsReload = false;
      for (const row of payload.results) {
        if (!row.item_code) continue;
        if (typeof row.value === 'number') {
          handleValueChange(row.item_code, row.value);
          filled += 1;
        } else if (row.item_code === 'qualified' && typeof row.value === 'boolean') {
          setResults((prev) => ({ ...prev, [row.item_code!]: row.value ? 'PASS' : 'FAIL' }));
          filled += 1;
        } else if (typeof row.value === 'string') {
          setTextValues((prev) => ({ ...prev, [row.item_code!]: row.value as string }));
          filled += 1;
        }
        if (row.image_count && row.image_count > 0) needsReload = true;
      }
      // 图片结果不广播 base64，静默刷新 detail（不显示整页 loading、不重挂页面）
      if (needsReload) void load(true);
      if (filled > 0) {
        message.success(`测量结果已回填 ${filled} 项（${payload.device_type ?? '测量设备'}）`);
      } else if (needsReload) {
        message.success('测量照片已回传');
      }
      return;
    }
    // 旧采集帧：从原始报文里取第 3 个数字
    if (payload.item_code) {
      const match = payload.raw?.match(/([\d.]+)/g);
      if (match && match.length >= 3) {
        const val = parseFloat(match[2]);
        if (!isNaN(val)) handleValueChange(payload.item_code, val);
      }
    }
  });

  /** 点击检测项：向本机 measurement-exe 下发测量任务（安灯等非测量设备不在此列） */
  const dispatchMeasurement = async (item: InspectionItem) => {
    if (dispatchingCode) return;
    setDispatchingCode(item.item_code);
    try {
      const result = await createMeasurementTask({
        work_card_id: cardId,
        item_code: item.item_code,
        station_code: config?.selected_station_code,
        station_name: config?.selected_station_name,
      });
      const code = item.item_code;
      setSentTasks((prev) => ({ ...prev, [code]: result.taskId }));
      // 绿色对勾 10 秒后恢复闪电图标，避免被误认为任务一直在跑
      window.setTimeout(() => {
        setSentTasks((prev) => {
          if (!prev[code]) return prev;
          const next = { ...prev };
          delete next[code];
          return next;
        });
      }, 10000);
      message.success(
        `已下发「${item.item_name}」→ ${result.adapterBaseUrl}（${result.deviceType} / ${result.paramCode}），请在测量设备上完成测量`,
      );
    } catch (e) {
      message.error(`下发测量失败：${(e as Error).message}`);
    } finally {
      setDispatchingCode(null);
    }
  };

  const load = (silent = false) => {
    if (!silent) setLoading(true);
    Promise.all([fetchWorkCardDetail(cardId), fetchInspectionItems({ workCardId: cardId }), fetchMeasuringTools()])
      .then(([detail, itemsRes, toolsRes]) => {
        setItems(itemsRes.items);
        setWorkSteps(detail.work_steps ?? []);
        const toolMap: Record<string, MeasuringTool> = {};
        for (const tool of toolsRes.items) {
          if (tool.tool_code) toolMap[tool.tool_code] = tool;
        }
        setTools(toolMap);
        // 分节标题的零件信息：零件名 + 型号 + 实例编码
        const badges: Record<string, PartBadge> = {};
        for (const part of detail.parts ?? []) {
          if (!part.part_code || badges[part.part_code]) continue;
          badges[part.part_code] = {
            name: part.part_name || part.part_code,
            model: part.model || '',
            code: part.barcode || part.part_code,
          };
        }
        setPartBadges(badges);
        if (detail.work_card.inspection_result?.items) {
          const restoredVals: Record<string, number | undefined> = {};
          const restoredTexts: Record<string, string | undefined> = {};
          const restoredResults: Record<string, ResultType> = {};
          const restoredImages: Record<string, InspectionImage[]> = {};
          for (const r of detail.work_card.inspection_result.items) {
            restoredVals[r.item_code] = r.measured_value;
            restoredTexts[r.item_code] = r.text_value;
            restoredResults[r.item_code] = r.result;
            if (r.image_urls?.length) {
              restoredImages[r.item_code] = r.image_urls;
            } else if (r.photo_object_ids?.[0]) {
              restoredImages[r.item_code] = [{ object_id: r.photo_object_ids[0] }];
            }
          }
          setValues(restoredVals);
          setTextValues(restoredTexts);
          setResults(restoredResults);
          setImageUrls(restoredImages);
        }
      })
      .catch((e) => message.error(`加载失败: ${e.message}`))
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    setView('inspect');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId]);

  const judge = (item: InspectionItem, val: number): ResultType => {
    const nominal = item.nominal_value ?? 0;
    const lower = item.lower_tolerance ?? 0;
    const upper = item.upper_tolerance ?? 0;
    if (val >= nominal + lower && val <= nominal + upper) return 'PASS';
    return 'FAIL';
  };

  /** 复制零部件实例编码；http 非安全上下文没有 clipboard 时退回 execCommand */
  const copyPartCode = async (code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const area = document.createElement('textarea');
        area.value = code;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      message.success('零部件实例编码已复制');
    } catch {
      message.error('复制失败，请手动选择复制');
    }
  };

  const handleValueChange = (itemCode: string, val: number | undefined) => {
    setValues((prev) => ({ ...prev, [itemCode]: val }));
    const item = items.find((i) => i.item_code === itemCode);
    if (item && val != null) {
      setResults((prev) => ({ ...prev, [itemCode]: judge(item, val) }));
    }
  };

  const handleManualJudge = (itemCode: string, result: ResultType) => {
    setResults((prev) => ({ ...prev, [itemCode]: result }));
  };

  /** 组装并保存检测结果；只提交已判定/有实测值的项，避免把已判定项回退成待检 */
  const saveResults = useCallback(async () => {
    const resultItems: InspectionResultItem[] = items
      .filter((item) => results[item.item_code] || values[item.item_code] != null)
      .map((item) => ({
        item_code: item.item_code,
        inspection_item_id: item.id,
        measured_value: values[item.item_code],
        text_value: textValues[item.item_code],
        result: results[item.item_code] ?? 'PENDING',
        photo_object_ids: imageUrls[item.item_code]?.length
          ? [imageUrls[item.item_code]![0].object_id]
          : undefined,
        image_urls: imageUrls[item.item_code],
        collected_by: item.inspection_method === 'auto' ? 'auto' : 'manual',
      }));
    if (resultItems.length === 0) {
      throw new Error('没有可保存的检测结果，请先录入测量值或人工判定');
    }
    const summary = {
      total: resultItems.length,
      PASS: resultItems.filter((r) => r.result === 'PASS').length,
      FAIL: resultItems.filter((r) => r.result === 'FAIL').length,
      PENDING: resultItems.filter((r) => r.result === 'PENDING').length,
    };
    const data: InspectionResultData = { items: resultItems, summary };
    await saveInspectionResult(cardId, data);
    return summary;
  }, [cardId, items, imageUrls, textValues, results, values]);

  /** 悬浮按钮：只保存，不结卡 */
  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const summary = await saveResults();
      message.success(
        `检测结果已保存（${summary.PASS}合格 / ${summary.FAIL}不合格 / ${summary.PENDING}待检）`,
      );
    } catch (e) {
      message.error(`保存失败: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [message, saveResults]);

  /** header「提交结果」：先落检测结果，再结卡 */
  const handleSubmitAndFinish = useCallback(async () => {
    setSaving(true);
    try {
      const summary = await saveResults();
      await submitWorkCard(cardId);
      message.success(
        `已提交并完成工卡（${summary.PASS}合格 / ${summary.FAIL}不合格）`,
      );
      load();
    } catch (e) {
      message.error(`提交失败: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, message, saveResults]);

  const hasJudged = useMemo(
    () => Object.values(results).some((r) => r === 'PASS' || r === 'FAIL'),
    [results],
  );

  const goDisposal = useCallback(() => setView('disposal'), []);
  const goInspect = useCallback(() => setView('inspect'), []);

  const prependButtons = useMemo<OPHeaderButton[]>(() => {
    if (view !== 'inspect' || !hasJudged) return [];
    return [
      {
        key: 'disposal',
        label: '处置',
        icon: <PartitionOutlined />,
        onClick: goDisposal,
      },
    ];
  }, [view, hasJudged, goDisposal]);

  const { rightButtons, agvModal } = useOpCardHeaderActions(cardId, {
    onSubmit: handleSubmitAndFinish,
    prependButtons,
  });
  const headerRightButtons = useMemo(
    () => (view === 'disposal' ? rightButtons.filter((b) => b.key === 'agv') : rightButtons),
    [view, rightButtons],
  );

  /** 当前工步：主屏选中的工步优先；副屏单独打开时回退到上次记录/第一个有检测项的工步 */
  const storedStepId = useMemo(() => {
    try {
      return localStorage.getItem(`op:selectedStep:${cardId}`) ?? undefined;
    } catch {
      return undefined;
    }
  }, [cardId]);
  const fallbackStepId = useMemo(
    () => items.find((item) => item.process_step_id)?.process_step_id,
    [items],
  );
  const activeStepId = selectedStepId ?? storedStepId ?? fallbackStepId;
  const stepsWithItems = useMemo(() => {
    const ids = new Set(items.map((item) => item.process_step_id).filter((id): id is string => !!id));
    return workSteps.filter((step) => step.process_step_id && ids.has(step.process_step_id));
  }, [items, workSteps]);
  const activeStep = workSteps.find((step) => step.process_step_id === activeStepId);
  const emptyStepText = activeStepId
    ? `当前工步${activeStep?.step_code ? ` ${activeStep.step_code} ` : ''}没有检测项` +
      (stepsWithItems.length > 0
        ? `；本卡检验项在 ${stepsWithItems
            .map((step) => step.step_code || step.process_step_name || step.step_name)
            .filter(Boolean)
            .join('、')}`
        : '')
    : '该工卡暂无检测项';
  const visibleItems = useMemo(
    () =>
      activeStepId
        ? items.filter((item) => item.process_step_id === activeStepId)
        : items,
    [items, activeStepId],
  );

  const groups = useMemo<InspectGroup[]>(() => {
    const map = new Map<string, InspectGroup>();
    for (const item of visibleItems) {
      const toolCode = item.measure_tool_code ?? '手动检测';
      const partCode = item.part_code ?? '';
      const key = `${partCode}::${toolCode}`;
      let group = map.get(key);
      if (!group) {
        group = { key, toolCode, partCode: partCode || undefined, items: [] };
        map.set(key, group);
      }
      group.items.push(item);
    }
    return Array.from(map.values());
  }, [visibleItems]);

  useOPHeader({
    isPutTitleLeft: true,
    title: view === 'disposal' ? '故检处置' : '故检检测',
    onBack: view === 'disposal' ? goInspect : undefined,
    rightButtons: headerRightButtons,
  });

  if (loading) {
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 48 }}>
          <Spin size="large" />
        </div>
        {agvModal}
      </>
    );
  }

  if (items.length === 0) {
    return (
      <>
        <div className="op-body">
          <Empty description="该工卡暂无检测项（请检查工步或零件是否已关联检测项）" />
        </div>
        {agvModal}
      </>
    );
  }

  if (view === 'disposal') {
    return (
      <>
        <InspectionDisposal
          cardId={cardId}
          items={items}
          results={results}
          values={values}
        />
        {agvModal}
      </>
    );
  }

  return (
    <div style={{ paddingBottom: 100 }}>
      <div className="op-body">
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
          <Text strong>检测内容（{visibleItems.length} 项）</Text>
        </div>
        {visibleItems.length === 0 ? (
          <Empty description={emptyStepText} />
        ) : null}
        {groups.map((group, sectionIndex) => {
          const deviceName = TOOL_DEVICE_LABELS[group.toolCode] ?? group.toolCode;
          const badge = group.partCode ? partBadges[group.partCode] : undefined;
          const partLabel = badge
            ? `#${sectionIndex + 1}、${badge.name}`
            : `#${sectionIndex + 1}、${group.partCode ?? '通用检测项'}`;
          // 型号和实例编码同一样式（浅色小字），跟在名称后面
          const titleSuffix = badge && (badge.model || badge.code) ? (
            <span key="title-suffix" className="op-inspect-code">
              {badge.model ? ` - ${badge.model}` : ''}
              {badge.code ? (
                <>
                  {` - (${shortenCode(badge.code)}`}
                  <Tooltip title="复制零部件实例编码">
                    <Button
                      type="text"
                      size="small"
                      className="op-inspect-copy"
                      icon={<CopyOutlined />}
                      onClick={() => void copyPartCode(badge.code)}
                    />
                  </Tooltip>
                  )
                </>
              ) : null}
            </span>
          ) : null;
          const fullLabel = badge
            ? `${partLabel}${badge.model ? ` - ${badge.model}` : ''}${badge.code ? ` - (${badge.code})` : ''}`
            : partLabel;
          return (
          <div key={group.key} className="op-inspect-section">
            <div className="op-inspect-title">
              <Text
                className="op-inspect-title-left"
                ellipsis={{
                  // antd 把 suffix 的类型写成 string，运行时按 ReactNode 渲染（Base/index.js 的 renderEllipsis）
                  suffix: titleSuffix as unknown as string,
                  tooltip: fullLabel,
                }}
              >
                {partLabel}
              </Text>
              <span className="op-inspect-device">{deviceName}</span>
            </div>
            <table className="measure-table" style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 'var(--op-font-base)' }}>
              <thead>
                <tr>
                  <th style={{ width: '18%', textAlign: 'left', padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>检测项</th>
                  <th style={{ width: '10%', textAlign: 'left', padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>工艺值</th>
                  <th style={{ width: '11%', textAlign: 'left', padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>公差</th>
                  <th style={{ width: '34%', textAlign: 'left', padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>测量值 / 测量结果</th>
                  <th style={{ width: '19%', textAlign: 'left', padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>是否合格</th>
                  <th style={{ width: '8%', textAlign: 'center', padding: '14px 8px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>去测量</th>
                </tr>
              </thead>
              <tbody>
                {group.items.map((item) => {
                  const val = values[item.item_code];
                  const result = results[item.item_code];
                  const isAuto = item.inspection_method !== 'manual';
                  const isImage = IMAGE_ITEM_CODES.has(item.item_code);
                  const isBool = BOOL_ITEM_CODES.has(item.item_code);
                  const isText = TEXT_ITEM_CODES.has(item.item_code);
                  const isNumeric = !isImage && !isBool && !isText;
                  const tool = tools[item.measure_tool_code ?? ''];
                  const toolSupported =
                    !!tool?.device_type && SUPPORTED_EXE_DEVICE_TYPES.has(tool.device_type);
                  const toolInUse = tool?.status === 'online' || tool?.status === 'normal';
                  const toolStatusLabel =
                    TOOL_STATUS_LABELS[tool?.status ?? ''] ?? tool?.status ?? '未知';
                  const toolWarning = `设备「${tool?.tool_name ?? item.measure_tool_code ?? '未知'}」状态：${toolStatusLabel}，暂不能下发测量`;
                  const images: InspectionImage[] = imageUrls[item.item_code] ?? [];
                  return (
                    <tr key={item.item_code}>
                      <td style={{ padding: '14px 12px', fontWeight: 500, borderBottom: '1px solid var(--op-border-subtle)' }}>
                        {item.item_name}
                      </td>
                      <td style={{ padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>
                        {isImage || isBool || isText ? '-' : (item.nominal_value ?? '-')}
                      </td>
                      <td style={{ padding: '14px 12px', color: 'var(--op-text-secondary)', borderBottom: '1px solid var(--op-border-subtle)' }}>
                        {item.lower_tolerance != null && item.upper_tolerance != null
                          ? `${item.lower_tolerance >= 0 ? '+' : ''}${item.lower_tolerance} ~ +${item.upper_tolerance}`
                          : item.quality_criteria ?? '-'}
                        {item.unit && ` ${item.unit}`}
                      </td>
                      <td style={{ padding: '14px 12px', borderBottom: '1px solid var(--op-border-subtle)' }}>
                        {images.length > 0 && (
                          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: isNumeric ? 8 : 0 }}>
                            {images.map((img) => (
                              <div key={img.object_id} style={{ width: 132 }}>
                                <img
                                  src={`/api/op/storage/${img.object_id}/preview`}
                                  alt={img.file_name ?? '测量照片'}
                                  style={{ width: 132, height: 96, objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in', border: '1px solid var(--op-border-subtle)' }}
                                  onClick={() => setPreviewId(img.object_id)}
                                />
                                <div style={{ marginTop: 4, fontSize: 'var(--op-font-sm)', color: 'var(--op-text-secondary)', wordBreak: 'break-all' }}>
                                  {img.description || img.file_name || '已回传照片'}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {isNumeric && (
                          <InputNumber
                            size="large"
                            style={{ width: '100%' }}
                            value={val}
                            suffix={item.unit || undefined}
                            placeholder="采集/输入"
                            onChange={(v) => handleValueChange(item.item_code, v ?? undefined)}
                          />
                        )}
                        {isBool && (
                          <span style={{ color: 'var(--op-text-secondary)' }}>
                            {result === 'PASS' ? '设备判定：合格' : result === 'FAIL' ? '设备判定：不合格' : '等待设备判定…'}
                          </span>
                        )}
                        {isText && (
                          <span style={{ color: textValues[item.item_code] ? 'var(--op-text-primary)' : 'var(--op-text-secondary)' }}>
                            {textValues[item.item_code] ?? '等待条码枪采集…'}
                          </span>
                        )}
                        {isImage && images.length === 0 && (
                          <span style={{ color: 'var(--op-text-secondary)' }}>等待测量程序回传照片…</span>
                        )}
                      </td>
                      <td style={{ padding: '14px 12px', borderBottom: '1px solid var(--op-border-subtle)' }}>
                        <Space wrap>
                          <Radio.Group
                            className={`op-judge-radio${
                              result === 'FAIL' ? ' is-fail' : result === 'PASS' ? ' is-pass' : ''
                            }`}
                            optionType="button"
                            buttonStyle="solid"
                            size="large"
                            value={result === 'PASS' || result === 'FAIL' ? result : undefined}
                            onChange={(e) => handleManualJudge(item.item_code, e.target.value as ResultType)}
                            options={[
                              { label: '合格', value: 'PASS' },
                              { label: '不合格', value: 'FAIL' },
                            ]}
                          />
                        </Space>
                      </td>
                      <td style={{ padding: '10px 8px', borderBottom: '1px solid var(--op-border-subtle)', textAlign: 'center' }}>
                        {isAuto && toolSupported ? (
                          toolInUse ? (
                            <Button
                              type="text"
                              shape="circle"
                              size="large"
                              loading={dispatchingCode === item.item_code}
                              icon={sentTasks[item.item_code] ? <CheckCircleOutlined /> : <ApiOutlined />}
                              onClick={() => void dispatchMeasurement(item)}
                              title={sentTasks[item.item_code] ? '已下发，可再次下发' : '下发测量任务'}
                              style={{ color: sentTasks[item.item_code] ? 'var(--op-status-completed)' : 'var(--op-accent, #4a7fb5)' }}
                            />
                          ) : (
                            <Tooltip title={toolWarning}>
                              <Button
                                type="text"
                                shape="circle"
                                size="large"
                                icon={<WarningOutlined />}
                                onClick={() => message.warning(toolWarning)}
                                style={{ color: 'var(--op-status-warning, #d48806)' }}
                              />
                            </Tooltip>
                          )
                        ) : (
                          <span style={{ color: 'var(--op-text-secondary)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          );
        })}
      </div>

      <button className="op-float-call" onClick={() => void handleSave()} style={{ background: saving ? 'rgba(74,127,181,0.5)' : undefined }}>
        <CheckCircleOutlined style={{ fontSize: 28 }} />
        <span className="op-float-call-label">{saving ? '保存中' : '保存结果'}</span>
      </button>
      {agvModal}
      <PhotoPreview
        open={!!previewId}
        src={previewId ? `/api/op/storage/${previewId}/preview` : ''}
        onClose={() => setPreviewId(null)}
      />
    </div>
  );
}
