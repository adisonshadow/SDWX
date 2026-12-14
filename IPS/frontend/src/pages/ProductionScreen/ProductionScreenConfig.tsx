/**
 * 生产大屏配置（高级产线业务 → 生产大屏）
 *
 * 配置保存在当前浏览器；「打开大屏」在新窗口打开 /line/screen/display。
 * 大屏页面按 1920×1080 设计，建议放在第二个屏幕后按 F11 全屏。
 */
import { useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Input,
  Row,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { ExportOutlined, SaveOutlined, UndoOutlined } from '@ant-design/icons';
import TitleWithHelp from '@/components/TitleWithHelp';
import { message } from '@/utils/antdAppApis';
import {
  DEFAULT_SCREEN_CONFIG,
  SCREEN_KPI_OPTIONS,
  SCREEN_REFRESH_OPTIONS,
  SCREEN_SECTION_OPTIONS,
  loadScreenConfig,
  saveScreenConfig,
  screenDisplayPath,
  type ScreenConfig,
  type ScreenSectionKey,
} from './screenConfig';
import './config.css';

const { Text, Title } = Typography;

export default function ProductionScreenConfigPage() {
  const [config, setConfig] = useState<ScreenConfig>(() => loadScreenConfig());

  const update = (patch: Partial<ScreenConfig>) => setConfig((prev) => ({ ...prev, ...patch }));

  const selectedKpis = SCREEN_KPI_OPTIONS.filter((item) => config.kpis.includes(item.code));
  const enabledSections = SCREEN_SECTION_OPTIONS.filter((item) => config.sections[item.key]);

  const save = (silent = false) => {
    saveScreenConfig(config);
    if (!silent) message.success('大屏配置已保存');
  };

  const openScreen = () => {
    save(true);
    window.open(screenDisplayPath(), '_blank', 'noopener,noreferrer');
  };

  const reset = () => {
    setConfig(DEFAULT_SCREEN_CONFIG);
    saveScreenConfig(DEFAULT_SCREEN_CONFIG);
    message.success('已恢复默认配置');
  };

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Card>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <Title level={4} style={{ margin: 0 }}>
                生产大屏
              </Title>
              <Text type="secondary">
                配置保存在当前浏览器。大屏按 1920×1080 设计，建议在第二个屏幕打开后按 F11 全屏。
              </Text>
            </div>
            <Space wrap>
              <Button icon={<UndoOutlined />} onClick={reset}>
                恢复默认
              </Button>
              <Button icon={<SaveOutlined />} onClick={() => save()}>
                保存配置
              </Button>
              <Button type="primary" icon={<ExportOutlined />} onClick={openScreen}>
                在新窗口打开大屏
              </Button>
            </Space>
          </div>
        </Card>

        <Row gutter={[16, 16]}>
          <Col xs={24} xl={14}>
            <Card
              title={
                <TitleWithHelp
                  title="大屏标题"
                  help="标题显示在大屏左上角；副标题是下面一行小字，可留空——留空时大屏只显示主标题，主标题与左侧 Logo 垂直居中对齐。只影响本机浏览器里打开的大屏。"
                />
              }
            >
              <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                <div className="ips-screen-config-field">
                  <span>主标题</span>
                  <Input
                    value={config.title}
                    maxLength={40}
                    showCount
                    placeholder="故检修理线 · 生产大屏"
                    onChange={(event) => update({ title: event.target.value })}
                  />
                </div>
                <div className="ips-screen-config-field">
                  <span>副标题</span>
                  <Input
                    value={config.subtitle}
                    maxLength={60}
                    allowClear
                    placeholder="可留空：留空时大屏只显示主标题"
                    onChange={(event) => update({ subtitle: event.target.value })}
                  />
                </div>
                <div className="ips-screen-config-field">
                  <span>自动刷新</span>
                  <Select
                    value={config.refreshSeconds}
                    style={{ width: 200 }}
                    options={SCREEN_REFRESH_OPTIONS}
                    onChange={(value) => update({ refreshSeconds: value })}
                  />
                </div>
              </Space>
            </Card>

            <Card
              style={{ marginTop: 16 }}
              title={
                <TitleWithHelp
                  title="顶部指标卡"
                  help="勾选要显示在大屏顶部的指标，顺序按下面列表顺序。指标值来自 /api/ips/screen/overview 的实时聚合。"
                />
              }
              extra={<Text type="secondary">已选 {selectedKpis.length} 项</Text>}
            >
              <Checkbox.Group
                value={config.kpis}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                  gap: 10,
                }}
                onChange={(values) => update({ kpis: values as string[] })}
              >
                {SCREEN_KPI_OPTIONS.map((item) => (
                  <Checkbox key={item.code} value={item.code}>
                    {item.label}
                  </Checkbox>
                ))}
              </Checkbox.Group>
              <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
                建议 4–6 项，保持大屏简洁；全不选时大屏显示全部指标。
              </Text>
            </Card>

            <Card style={{ marginTop: 16 }} title="内容模块">
              <div className="ips-screen-config-sections">
                {SCREEN_SECTION_OPTIONS.map((section) => (
                  <label key={section.key}>
                    <Checkbox
                      checked={config.sections[section.key as ScreenSectionKey]}
                      onChange={(event) =>
                        update({
                          sections: { ...config.sections, [section.key]: event.target.checked },
                        })
                      }
                    />
                    <span>
                      <strong>{section.label}</strong>
                      <Text type="secondary">{section.description}</Text>
                    </span>
                  </label>
                ))}
              </div>
              <Alert
                style={{ marginTop: 14 }}
                type="info"
                showIcon
                title="隐藏模块后大屏会自动重排；建议至少保留「令号 / 工卡状态」「完工趋势」「异常与呼叫」中的一项，中间区域才不会空。"
              />
            </Card>
          </Col>

          <Col xs={24} xl={10}>
            <Card title="大屏预览" extra={<Tag>1920 × 1080</Tag>}>
              <div className="ips-screen-config-preview">
                <div
                  className={`ips-screen-config-preview-head${config.subtitle ? '' : ' is-single'}`}
                >
                  <strong>{config.title || '未命名大屏'}</strong>
                  {config.subtitle ? <span>{config.subtitle}</span> : null}
                </div>
                {selectedKpis.length ? (
                  <div className="ips-screen-config-preview-kpis">
                    {selectedKpis.slice(0, 6).map((item) => (
                      <div key={item.code}>
                        <span>{item.label}</span>
                        <b>--</b>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ips-screen-config-preview-empty">
                    未选择指标，大屏将显示全部 6 项
                  </div>
                )}
                <div className="ips-screen-config-preview-modules">
                  {enabledSections.map((section) => (
                    <i key={section.key}>{section.label}</i>
                  ))}
                  {!enabledSections.length ? <i>未选择内容模块</i> : null}
                </div>
                <div className="ips-screen-config-preview-ticker">
                  <b>LIVE</b>
                  每 {config.refreshSeconds} 秒自动刷新 · 底部滚动信息
                  {config.sections.ticker ? '已开启' : '已关闭'}
                </div>
              </div>

              <Button
                type="primary"
                block
                size="large"
                icon={<ExportOutlined />}
                style={{ marginTop: 16 }}
                onClick={openScreen}
              >
                在新窗口打开网页大屏
              </Button>
              <Text
                type="secondary"
                style={{ display: 'block', marginTop: 10, textAlign: 'center' }}
              >
                先保存配置，再打开大屏；大屏窗口会按配置渲染
              </Text>
            </Card>
          </Col>
        </Row>
      </Space>
    </PageContainer>
  );
}
