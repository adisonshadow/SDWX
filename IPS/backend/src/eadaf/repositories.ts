/**
 * Repositories — 领域概念到 EADAF routePath 的适配层
 *
 * 业务编排路由 (op.routes.ts) 通过 repo 操作领域数据，repo 内部调用 EADAFClient。
 * 命名约定：实体字段 camelCase（scheduling 模块例外）。
 */
import { eadafClient } from './EADAFClient.js';
import { EADAF_ROUTES } from '@fmms/shared/ips';
import { rollupWbsStatus } from '../lib/wbsRules.js';
import type {
  FindResult,
  WorkshopOrder,
  WbsNode,
  WorkCard,
  WorkCardTask,
  SingleUnitPlan,
  BopInstance,
  WorkCardKitRequirement,
  WorkCardPart,
  WorkCardPlanSlot,
  Workstation,
  Product,
  Material,
  MaterialTag,
  MaterialSeries,
  MaterialSubstitution,
  ProcessOperation,
  ProcessStep,
  ProcessStepEdge,
  ProcessOperationMaterial,
  BopScheme,
  BopOperationNode,
  BopOperationEdge,
  BomScheme,
  BomSchemeNode,
  InspectionItem,
  OperationInstance,
  StepInstance,
  WorkCardOutsourcing,
  WorkCardEdge,
  FactoryOrder,
  ScheduleConfig,
  WorkstationCapacity,
  WorkHourMedian,
  AlertRecord,
} from '@fmms/shared/ips';

const R = EADAF_ROUTES;

/**
 * 按 id 取单条记录。
 *
 * EADAF Find 的服务端过滤不支持 `id` 字段（实测 ?id=xxx 被忽略，返回全部），
 * 故先按关联字段拉一页再在本地精确匹配 id；匹配不到回退按业务 code 字段匹配。
 */
async function findItemById<T extends { id?: string }>(
  routePath: string,
  id: string,
  filter: Record<string, unknown>,
  codeField?: string,
): Promise<T | null> {
  // EADAF Find 不支持 id 过滤；必须分页拉全再本地匹配（不能只扫前 100 行）
  const res = await eadafClient.findAll<T>(routePath, { filter: { ...filter } });
  const byId = res.items.find((it) => it.id === id);
  if (byId) return byId;
  if (codeField) {
    const byCode = res.items.find((it) => (it as Record<string, unknown>)[codeField] === id);
    if (byCode) return byCode;
  }
  return null;
}

// ============ 工位 ============
export const workstationRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<Workstation>(R.workstation, filter)
      : eadafClient.find<Workstation>(R.workstation),
  getByStationNo: async (stationNo: string) => {
    const res = await eadafClient.findFiltered<Workstation>(R.workstation, { stationNo });
    return res.items[0] ?? null;
  },
  get: async (id: string) => findItemById<Workstation>(R.workstation, id, {}, 'stationNo'),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<Workstation>(R.workstation, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<Workstation>(R.workstation, id, body),
};

// ============ 产品 / 物料 ============
export const productRepo = {
  list: () => eadafClient.find<Product>(R.product),
  get: async (id: string) => findItemById<Product>(R.product, id, {}, 'productNo'),
  getByProductNo: async (productNo: string) => {
    const res = await eadafClient.findFiltered<Product>(R.product, { productNo });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<Product>(R.product, body),
};

export const materialRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<Material>(R.material, filter)
      : eadafClient.find<Material>(R.material),
  /** 分页拉全（物料主数据列表/引用统计需要全量扫描） */
  listAll: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findAll<Material>(R.material, { filter })
      : eadafClient.findAll<Material>(R.material),
  get: async (id: string) => findItemById<Material>(R.material, id, {}, 'materialNo'),
  getByMaterialNo: async (materialNo: string) => {
    const res = await eadafClient.findFiltered<Material>(R.material, { materialNo });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<Material>(R.material, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<Material>(R.material, id, body),
};

// ============ 物料标签 / 物料族 / 替代关系 ============
export const materialTagRepo = {
  listAll: () => eadafClient.findAll<MaterialTag>(R.materialTag),
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<MaterialTag>(R.materialTag, filter)
      : eadafClient.find<MaterialTag>(R.materialTag),
  getByCode: async (tagCode: string) => {
    const res = await eadafClient.findFiltered<MaterialTag>(R.materialTag, { tagCode });
    return res.items[0] ?? null;
  },
  get: async (id: string) => findItemById<MaterialTag>(R.materialTag, id, {}, 'tagCode'),
  create: (body: Record<string, unknown>) => eadafClient.create<MaterialTag>(R.materialTag, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<MaterialTag>(R.materialTag, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.materialTag, id),
};

export const materialSeriesRepo = {
  listAll: () => eadafClient.findAll<MaterialSeries>(R.materialSeries),
  get: async (id: string) => findItemById<MaterialSeries>(R.materialSeries, id, {}, 'seriesCode'),
  getByCode: async (seriesCode: string) => {
    const res = await eadafClient.findFiltered<MaterialSeries>(R.materialSeries, { seriesCode });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) =>
    eadafClient.create<MaterialSeries>(R.materialSeries, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<MaterialSeries>(R.materialSeries, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.materialSeries, id),
};

export const materialSubstitutionRepo = {
  listAll: () => eadafClient.findAll<MaterialSubstitution>(R.materialSubstitution),
  listByMaterial: async (materialId: string) => {
    const [from, to] = await Promise.all([
      eadafClient.findAll<MaterialSubstitution>(R.materialSubstitution, {
        filter: { fromMaterialId: materialId },
      }),
      eadafClient.findAll<MaterialSubstitution>(R.materialSubstitution, {
        filter: { toMaterialId: materialId },
      }),
    ]);
    const seen = new Set<string>();
    return [...from.items, ...to.items].filter((it) => {
      if (!it.id || seen.has(it.id)) return false;
      seen.add(it.id);
      return true;
    });
  },
  get: async (id: string) =>
    findItemById<MaterialSubstitution>(R.materialSubstitution, id, {}, 'substitutionNo'),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<MaterialSubstitution>(R.materialSubstitution, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<MaterialSubstitution>(R.materialSubstitution, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.materialSubstitution, id),
};

// ============ 工序定义 / 工步 / BOP 方案 ============
export const processOperationRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<ProcessOperation>(R.processOperation, filter)
      : eadafClient.find<ProcessOperation>(R.processOperation),
  /** 分页拉全（物料被引用统计等聚合场景） */
  listAll: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findAll<ProcessOperation>(R.processOperation, { filter })
      : eadafClient.findAll<ProcessOperation>(R.processOperation),
  get: async (id: string) =>
    findItemById<ProcessOperation>(R.processOperation, id, {}, 'operationNo'),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<ProcessOperation>(R.processOperation, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<ProcessOperation>(R.processOperation, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.processOperation, id),
};

export const processStepRepo = {
  /** 按标准工序取工步；EADAF Find 无排序，按 sortOrder 再按 stepNo 排序 */
  listByOperation: async (operationId: string) => {
    const res = await eadafClient.findFiltered<ProcessStep>(
      R.processStep,
      { operationId },
      { limit: 200 },
    );
    return {
      ...res,
      items: [...res.items].sort((a, b) => {
        const so = Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0);
        if (so !== 0) return so;
        return String(a.stepNo ?? '').localeCompare(String(b.stepNo ?? ''));
      }),
    };
  },
  get: async (id: string) => findItemById<ProcessStep>(R.processStep, id, {}),
  create: (body: Record<string, unknown>) => eadafClient.create<ProcessStep>(R.processStep, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<ProcessStep>(R.processStep, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.processStep, id),
};

export const processStepEdgeRepo = {
  listByFromSteps: async (stepIds: string[]): Promise<ProcessStepEdge[]> => {
    if (stepIds.length === 0) return [];
    const all = await Promise.all(
      stepIds.map((fromStepId) =>
        eadafClient.findFiltered<ProcessStepEdge>(R.processStepEdge, { fromStepId }, { limit: 100 }),
      ),
    );
    const seen = new Set<string>();
    const items: ProcessStepEdge[] = [];
    for (const r of all) {
      for (const e of r.items) {
        if (e.id && seen.has(e.id)) continue;
        if (e.id) seen.add(e.id);
        items.push(e);
      }
    }
    return items;
  },
  create: (body: Record<string, unknown>) =>
    eadafClient.create<ProcessStepEdge>(R.processStepEdge, body),
  delete: (id: string) => eadafClient.deleteOne(R.processStepEdge, id),
};

export const processOperationMaterialRepo = {
  listByOperation: (operationId: string) =>
    eadafClient.findFiltered<ProcessOperationMaterial>(
      R.processOperationMaterial,
      { operationId },
      { limit: 200 },
    ),
  /** 分页拉全（物料被引用统计） */
  listAll: () =>
    eadafClient.findAll<ProcessOperationMaterial>(R.processOperationMaterial),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<ProcessOperationMaterial>(R.processOperationMaterial, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<ProcessOperationMaterial>(R.processOperationMaterial, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.processOperationMaterial, id),
};

export const inspectionItemRepo = {
  listByProcessStep: (processStepId: string) =>
    eadafClient.findFiltered<InspectionItem>(R.inspectionItem, { processStepId }, { limit: 200 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<InspectionItem>(R.inspectionItem, body),
  delete: (id: string) => eadafClient.deleteOne(R.inspectionItem, id),
};

export const bopSchemeRepo = {
  get: async (id: string) => findItemById<BopScheme>(R.bopScheme, id, {}),
  /** 分页拉全（作废引用检查/被引用统计用） */
  listAll: async (filter?: Record<string, unknown>) =>
    eadafClient.findAll<BopScheme>(R.bopScheme, filter ? { filter } : {}),
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<BopScheme>(R.bopScheme, filter)
      : eadafClient.find<BopScheme>(R.bopScheme),
  create: (body: Record<string, unknown>) => eadafClient.create<BopScheme>(R.bopScheme, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<BopScheme>(R.bopScheme, id, body),
  /** 按机型+修理方式查找已发布 BOP 方案 */
  findPublished: async (productModel: string, repairMethod: string) => {
    const res = await eadafClient.findFiltered<BopScheme>(R.bopScheme, {
      productModel,
      repairMethod,
      versionStatus: 'PUBLISHED',
    });
    return res.items[0] ?? null;
  },
};

export const bopOperationNodeRepo = {
  /**
   * 按 BOP 方案取工序节点。EADAF Find 无 ORDER BY，返回顺序不稳定，
   * 必须按 sortOrder 排序（投产/编号/DAG/WBS 顺序都依赖它）。
   */
  listByScheme: async (bopSchemeId: string) => {
    const res = await eadafClient.findFiltered<BopOperationNode>(
      R.bopOperationNode,
      { bopSchemeId },
      { limit: 200 },
    );
    return {
      ...res,
      items: [...res.items].sort((a, b) => {
        const so = Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0);
        if (so !== 0) return so;
        return String(a.nodeNo ?? '').localeCompare(String(b.nodeNo ?? ''));
      }),
    };
  },
  listByOperation: (operationId: string) =>
    eadafClient.findFiltered<BopOperationNode>(R.bopOperationNode, { operationId }, { limit: 200 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<BopOperationNode>(R.bopOperationNode, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<BopOperationNode>(R.bopOperationNode, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.bopOperationNode, id),
};

export const bopOperationEdgeRepo = {
  listByScheme: (bopSchemeId: string) =>
    eadafClient.findFiltered<BopOperationEdge>(R.bopOperationEdge, { bopSchemeId }, { limit: 500 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<BopOperationEdge>(R.bopOperationEdge, body),
  delete: (id: string) => eadafClient.deleteOne(R.bopOperationEdge, id),
};

// ============ BOM 方案 ============
export const bomSchemeRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<BomScheme>(R.bomScheme, filter)
      : eadafClient.find<BomScheme>(R.bomScheme),
  /** 分页拉全（被引用统计 / REF 校验需要全量扫描） */
  listAll: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findAll<BomScheme>(R.bomScheme, { filter })
      : eadafClient.findAll<BomScheme>(R.bomScheme),
  get: async (id: string) => findItemById<BomScheme>(R.bomScheme, id, {}),
  getByBomNo: async (bomNo: string) => {
    const res = await eadafClient.findFiltered<BomScheme>(R.bomScheme, { bomNo });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<BomScheme>(R.bomScheme, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<BomScheme>(R.bomScheme, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.bomScheme, id),
};

export const bomSchemeNodeRepo = {
  listByScheme: (bomSchemeId: string) =>
    eadafClient.findFiltered<BomSchemeNode>(R.bomSchemeNode, { bomSchemeId }, { limit: 100 }),
  /** 分页拉全（BOM 树/展开计算，节点可能超过 100） */
  listAllByScheme: (bomSchemeId: string) =>
    eadafClient.findAll<BomSchemeNode>(R.bomSchemeNode, { filter: { bomSchemeId } }),
  get: async (id: string) => findItemById<BomSchemeNode>(R.bomSchemeNode, id, {}),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<BomSchemeNode>(R.bomSchemeNode, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<BomSchemeNode>(R.bomSchemeNode, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.bomSchemeNode, id),
};

// ============ 厂级指令 / 车间令号 ============
export const factoryOrderRepo = {
  list: () => eadafClient.find<FactoryOrder>(R.factoryOrder),
  get: async (id: string) => findItemById<FactoryOrder>(R.factoryOrder, id, {}, 'factoryOrderNo'),
  getByNo: async (factoryOrderNo: string) => {
    const res = await eadafClient.findFiltered<FactoryOrder>(R.factoryOrder, { factoryOrderNo });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<FactoryOrder>(R.factoryOrder, body),
};

export const workshopOrderRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<WorkshopOrder>(R.workshopOrder, filter)
      : eadafClient.find<WorkshopOrder>(R.workshopOrder),
  get: async (id: string) =>
    findItemById<WorkshopOrder>(R.workshopOrder, id, {}, 'workshopOrderNo'),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkshopOrder>(R.workshopOrder, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkshopOrder>(R.workshopOrder, id, body),
};

// ============ BOP / 工序 / 工步实例 ============
export const bopInstanceRepo = {
  getByWorkshopOrder: async (workshopOrderId: string) => {
    const res = await eadafClient.findFiltered<BopInstance>(R.bopInstance, { workshopOrderId });
    return res.items[0] ?? null;
  },
  /** 按 BOP 方案查实例（作废引用检查用） */
  listByScheme: (bopSchemeId: string) =>
    eadafClient.findFiltered<BopInstance>(R.bopInstance, { bopSchemeId }, { limit: 200 }),
  listAll: () => eadafClient.findAll<BopInstance>(R.bopInstance),
  create: (body: Record<string, unknown>) => eadafClient.create<BopInstance>(R.bopInstance, body),
};

/** BOM 实例（投产时按方案冻结一棵树） */
export const bomInstanceRepo = {
  getByWorkshopOrder: async (workshopOrderId: string) => {
    const res = await eadafClient.findFiltered<Record<string, unknown>>(R.bomInstance, { workshopOrderId });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<Record<string, unknown>>(R.bomInstance, body),
};

export const bomInstanceNodeRepo = {
  listByInstance: (bomInstanceId: string) =>
    eadafClient.findFiltered<Record<string, unknown>>(R.bomInstanceNode, { bomInstanceId }, { limit: 100 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<Record<string, unknown>>(R.bomInstanceNode, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<Record<string, unknown>>(R.bomInstanceNode, id, body),
};

export const operationInstanceRepo = {
  listByBopInstance: (bopInstanceId: string) =>
    eadafClient.findFiltered<OperationInstance>(R.operationInstance, { bopInstanceId }, { limit: 200 }),
  get: async (id: string) => findItemById<OperationInstance>(R.operationInstance, id, {}),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<OperationInstance>(R.operationInstance, body),
};

export const stepInstanceRepo = {
  /** 按工序实例取工步实例；EADAF Find 无排序，按 stepNo 排序（S01→S02→S03） */
  listByOperation: async (operationInstanceId: string) => {
    const res = await eadafClient.findFiltered<StepInstance>(
      R.stepInstance,
      { operationInstanceId },
      { limit: 200 },
    );
    return {
      ...res,
      items: [...res.items].sort((a, b) => String(a.stepNo ?? '').localeCompare(String(b.stepNo ?? ''))),
    };
  },
  create: (body: Record<string, unknown>) => eadafClient.create<StepInstance>(R.stepInstance, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<StepInstance>(R.stepInstance, id, body),
};

// ============ 工卡 ============
export const workCardRepo = {
  list: (
    filter?: Record<string, unknown>,
    opts: { limit?: number; skip?: number } = {},
  ) => {
    const limit = Math.min(opts.limit ?? 100, 100);
    const skip = opts.skip ?? 0;
    return filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<WorkCard>(R.workCard, filter, { limit, skip })
      : eadafClient.find<WorkCard>(R.workCard, { limit, skip });
  },
  /** 按 workshopOrderId 列出全部工卡（分页拉全，避免 >100 张时截断） */
  listByOrder: (workshopOrderId: string) =>
    eadafClient.findAll<WorkCard>(R.workCard, { filter: { workshopOrderId } }),
  /** 分页拉全（投产/引擎等需要处理全部工卡的场景） */
  listAll: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findAll<WorkCard>(R.workCard, { filter })
      : eadafClient.findAll<WorkCard>(R.workCard),
  get: async (id: string) => findItemById<WorkCard>(R.workCard, id, {}, 'workCardNo'),
  getByNo: async (workCardNo: string) => {
    const res = await eadafClient.findFiltered<WorkCard>(R.workCard, { workCardNo });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<WorkCard>(R.workCard, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCard>(R.workCard, id, body),
};

export const workCardEdgeRepo = {
  listByFrom: (fromWorkCardId: string) =>
    eadafClient.findFiltered<WorkCardEdge>(R.workCardEdge, { fromWorkCardId }, { limit: 100 }),
  listByTo: (toWorkCardId: string) =>
    eadafClient.findFiltered<WorkCardEdge>(R.workCardEdge, { toWorkCardId }, { limit: 100 }),
  /** 全量分页拉取（甘特/详情按令号过滤用；findAll 自动分页，不设 5000 硬上限） */
  listAll: (): Promise<WorkCardEdge[]> => eadafClient.findAll<WorkCardEdge>(R.workCardEdge).then((r) => r.items),
  create: (body: Record<string, unknown>) => eadafClient.create<WorkCardEdge>(R.workCardEdge, body),
};

// ============ 单台计划 / 工卡任务 ============
export const singleUnitPlanRepo = {
  getByWorkshopOrder: async (workshopOrderId: string) => {
    const res = await eadafClient.findFiltered<SingleUnitPlan>(R.singleUnitPlan, {
      workshopOrderId,
    });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) =>
    eadafClient.create<SingleUnitPlan>(R.singleUnitPlan, body),
};

export const workCardTaskRepo = {
  get: async (id: string) => findItemById<WorkCardTask>(R.workCardTask, id, {}),
  listAll: () => eadafClient.findAll<WorkCardTask>(R.workCardTask),
  listByPlan: (singleUnitPlanId: string) =>
    eadafClient.findAll<WorkCardTask>(R.workCardTask, { filter: { singleUnitPlanId } }),
  listByOrder: async (workshopOrderId: string): Promise<FindResult<WorkCardTask>> => {
    const plan = await singleUnitPlanRepo.getByWorkshopOrder(workshopOrderId);
    if (!plan?.id) return { items: [], total: 0 };
    return workCardTaskRepo.listByPlan(plan.id);
  },
  create: (body: Record<string, unknown>) => eadafClient.create<WorkCardTask>(R.workCardTask, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCardTask>(R.workCardTask, id, body),
};

// ============ 齐套需求 / 委外 ============
// ============ 工卡零件 / 齐套需求 / 委外 ============
export const workCardPartRepo = {
  listByCard: (workCardId: string) =>
    eadafClient.findFiltered<WorkCardPart>(R.workCardPart, { workCardId }, { limit: 200 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkCardPart>(R.workCardPart, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCardPart>(R.workCardPart, id, body),
};

export const kitRequirementRepo = {
  listByCard: (workCardId: string) =>
    eadafClient.findFiltered<WorkCardKitRequirement>(R.workCardKitRequirement, { workCardId }, { limit: 200 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkCardKitRequirement>(R.workCardKitRequirement, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCardKitRequirement>(R.workCardKitRequirement, id, body),
};

export const outsourcingRepo = {
  listByCard: (workCardId: string) =>
    eadafClient.findFiltered<WorkCardOutsourcing>(R.workCardOutsourcing, { workCardId }, { limit: 200 }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkCardOutsourcing>(R.workCardOutsourcing, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCardOutsourcing>(R.workCardOutsourcing, id, body),
};

// ============ WBS 节点 ============
export const wbsNodeRepo = {
  /** 按令号列出全部 WBS 节点（分页拉全；>100 节点不会被截断） */
  listByOrder: (workshopOrderId: string) =>
    eadafClient.findAll<WbsNode>(R.wbsNode, { filter: { workshopOrderId } }),
  get: async (id: string) => findItemById<WbsNode>(R.wbsNode, id, {}, 'code'),
  getByCode: async (code: string) => {
    const res = await eadafClient.findFiltered<WbsNode>(R.wbsNode, { code });
    return res.items[0] ?? null;
  },
  create: (body: Record<string, unknown>) => eadafClient.create<WbsNode>(R.wbsNode, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WbsNode>(R.wbsNode, id, body),
};

/** WBS 树节点（带 children） */
export interface WbsTreeNode extends WbsNode {
  children?: WbsTreeNode[];
}

/**
 * 将扁平 WBS 节点列表组装为多级树。
 * 排序：level 升序、sortOrder 升序。
 */
export function buildWbsTree(nodes: WbsNode[]): WbsTreeNode[] {
  const sorted = [...nodes].sort((a, b) => {
    const la = a.level ?? 0;
    const lb = b.level ?? 0;
    if (la !== lb) return la - lb;
    const so = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    if (so !== 0) return so;
    return String(a.code ?? '').localeCompare(String(b.code ?? ''), undefined, { numeric: true });
  });
  const byId = new Map<string, WbsTreeNode>();
  const roots: WbsTreeNode[] = [];
  for (const n of sorted) {
    if (n.id) byId.set(n.id, { ...n, children: [] });
  }
  for (const n of sorted) {
    if (!n.id) continue;
    const node = byId.get(n.id)!;
    if (n.parentId && byId.has(n.parentId)) {
      byId.get(n.parentId)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

// ============ 排产配置 / 产能 / 工时中位数 / 时段 ============
export const scheduleConfigRepo = {
  /** 取默认配置（configKey=DEFAULT） */
  getDefault: async () => {
    const res = await eadafClient.findFiltered<ScheduleConfig>(R.scheduleConfig, {
      configKey: 'DEFAULT',
    });
    return res.items[0] ?? null;
  },
  list: () => eadafClient.find<ScheduleConfig>(R.scheduleConfig),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<ScheduleConfig>(R.scheduleConfig, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<ScheduleConfig>(R.scheduleConfig, id, body),
};

export const workstationCapacityRepo = {
  list: () => eadafClient.find<WorkstationCapacity>(R.workstationCapacity),
  listByWorkstation: (workstationId: string) =>
    eadafClient.findFiltered<WorkstationCapacity>(R.workstationCapacity, { workstationId }),
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkstationCapacity>(R.workstationCapacity, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkstationCapacity>(R.workstationCapacity, id, body),
};

export const workHourMedianRepo = {
  list: () => eadafClient.find<WorkHourMedian>(R.workHourMedian),
  /** 按机型+修理方式+工序取中位数 */
  get: async (productModel: string, repairMethod: string, processOperationId: string) => {
    const res = await eadafClient.findFiltered<WorkHourMedian>(R.workHourMedian, {
      productModel,
      repairMethod,
      processOperationId,
    });
    return res.items[0] ?? null;
  },
};

export const workCardPlanSlotRepo = {
  listByCard: (workCardId: string) =>
    eadafClient.findAll<WorkCardPlanSlot>(R.workCardPlanSlot, { filter: { workCardId } }),
  listAll: (): Promise<FindResult<WorkCardPlanSlot>> => eadafClient.findAll<WorkCardPlanSlot>(R.workCardPlanSlot),
  listByWorkstation: async (workstationId: string): Promise<FindResult<WorkCardPlanSlot>> => {
    // 直接按 workstationId 过滤并分页拉全，避免“先取工位下工卡再逐卡取时段”的 N+1 与 100 条截断
    return eadafClient.findAll<WorkCardPlanSlot>(R.workCardPlanSlot, {
      filter: { workstationId },
    });
  },
  create: (body: Record<string, unknown>) =>
    eadafClient.create<WorkCardPlanSlot>(R.workCardPlanSlot, body),
  update: (id: string, body: Record<string, unknown>) =>
    eadafClient.update<WorkCardPlanSlot>(R.workCardPlanSlot, id, body),
  delete: (id: string) => eadafClient.deleteOne(R.workCardPlanSlot, id),
};

// ============ 预警 ============
export const alertRecordRepo = {
  list: (filter?: Record<string, unknown>) =>
    filter && Object.keys(filter).length > 0
      ? eadafClient.findFiltered<AlertRecord>(R.alertRecord, filter)
      : eadafClient.find<AlertRecord>(R.alertRecord),
  create: (body: Record<string, unknown>) => eadafClient.create<AlertRecord>(R.alertRecord, body),
};

// ============ 跨实体聚合 ============

/** 取令号聚合视图（车间令号 + 工卡列表 + 单台计划 + BOP 实例） */
export async function getOrderOverview(
  workshopOrderId: string,
): Promise<{
  workshopOrder: WorkshopOrder | null;
  workCards: Array<WorkCard & { operationName?: string | null }>;
  singleUnitPlanId: string | null;
  singleUnitPlanName: string | null;
  bopInstanceId: string | null;
  bopInstanceName: string | null;
}> {
  const [order, cards, plan, bopInstance] = await Promise.all([
    workshopOrderRepo.get(workshopOrderId),
    workCardRepo.listByOrder(workshopOrderId),
    singleUnitPlanRepo.getByWorkshopOrder(workshopOrderId),
    bopInstanceRepo.getByWorkshopOrder(workshopOrderId),
  ]);

  /** 工卡缺 name 时，用工序实例 name / 标准工序 name / 来源节点号兜底 */
  let opLabelById = new Map<string, string>();
  if (bopInstance?.id) {
    const opInsts = await operationInstanceRepo
      .listByBopInstance(bopInstance.id)
      .catch(() => ({ items: [] as OperationInstance[] }));
    const missingProcessIds = [
      ...new Set(
        opInsts.items
          .filter((o) => {
            if (!o.id || !o.processOperationId) return false;
            return !(o.name || o.sourceNodeNo || '').trim();
          })
          .map((o) => o.processOperationId),
      ),
    ];
    const processNameById = new Map<string, string>();
    await Promise.all(
      missingProcessIds.map(async (pid) => {
        const po = await processOperationRepo.get(pid).catch(() => null);
        const label = (po?.name || po?.operationNo || '').trim();
        if (label) processNameById.set(pid, label);
      }),
    );
    for (const o of opInsts.items) {
      if (!o.id) continue;
      const label = (
        o.name ||
        o.sourceNodeNo ||
        (o.processOperationId ? processNameById.get(o.processOperationId) : '') ||
        ''
      ).trim();
      if (label) opLabelById.set(o.id, label);
    }
  }

  const workCards = cards.items
    .map((c) => {
      const opLabel = c.operationInstanceId ? opLabelById.get(c.operationInstanceId) : undefined;
      const displayName = (c.name || opLabel || '').trim() || null;
      return { ...c, name: c.name || displayName, operationName: displayName };
    })
    // EADAF Find 无排序：按管道序号（排产/投产顺序）再按工卡号排序，保证令号详情与顺序一致
    .sort((a, b) => {
      const pa = Number(a.pipelineOrder ?? Number.MAX_SAFE_INTEGER);
      const pb = Number(b.pipelineOrder ?? Number.MAX_SAFE_INTEGER);
      if (pa !== pb) return pa - pb;
      return String(a.workCardNo ?? '').localeCompare(String(b.workCardNo ?? ''));
    });

  let bopInstanceName = (bopInstance?.name || '').trim() || null;
  if (!bopInstanceName && bopInstance?.bopSchemeId) {
    const scheme = await bopSchemeRepo.get(bopInstance.bopSchemeId).catch(() => null);
    bopInstanceName = (scheme?.name || '').trim() || null;
  }
  const orderNo = order?.workshopOrderNo;
  if (!bopInstanceName && bopInstance?.id && orderNo) {
    bopInstanceName = `${orderNo} 维修方案实例`;
  }
  const singleUnitPlanName =
    (plan?.name || '').trim() ||
    (plan?.id && orderNo ? `${orderNo} 单台计划` : null);

  return {
    workshopOrder: order,
    workCards,
    singleUnitPlanId: plan?.id ?? null,
    singleUnitPlanName,
    bopInstanceId: bopInstance?.id ?? null,
    bopInstanceName,
  };
}

/**
 * 齐套校验：检查工卡的齐套需求是否全部满足。
 * 返回 { satisfied, requirements, missing }。
 */
export async function checkKit(workCardId: string): Promise<{
  satisfied: boolean;
  total: number;
  satisfiedCount: number;
  missing: number;
}> {
  const res = await kitRequirementRepo.listByCard(workCardId);
  const total = res.items.length;
  const satisfiedCount = res.items.filter((r) => r.satisfied).length;
  return {
    // 没有齐套要求 = 天然满足，否则无需求工卡永远无法恢复
    satisfied: total === 0 ? true : satisfiedCount === total,
    total,
    satisfiedCount,
    missing: total - satisfiedCount,
  };
}

/**
 * 结卡前校验并收口工步（IPS 管理端提交路径）：
 * - 强制检验点（且定义了检验项）必须全部 PASS，否则拒绝提交；
 * - 按检验记录汇总回写 StepInstance.inspectionResult；
 * - 提交时所有工步状态收口为 DONE（当前无逐工步执行入口）。
 */
export async function validateAndSyncCardStepsForSubmit(
  card: WorkCard,
): Promise<{ ok: boolean; message?: string }> {
  if (!card.id || !card.operationInstanceId) return { ok: true };
  const steps = (await stepInstanceRepo.listByOperation(card.operationInstanceId).catch(() => ({ items: [] }))).items;
  if (!steps.length) return { ok: true };
  const opInstance = await operationInstanceRepo.get(card.operationInstanceId).catch(() => null);
  const processSteps = opInstance?.processOperationId
    ? (await processStepRepo.listByOperation(opInstance.processOperationId).catch(() => ({ items: [] }))).items
    : [];
  const psById = new Map(processSteps.filter((s) => s.id).map((s) => [String(s.id), s]));
  const records = await eadafClient
    .findAll<Record<string, unknown>>(EADAF_ROUTES.inspectionRecord, { filter: { workCardId: card.id } })
    .catch(() => ({ items: [] as Record<string, unknown>[] }));
  const resultsByStep = new Map<string, string[]>();
  for (const r of records.items) {
    const sid = typeof r.stepInstanceId === 'string' ? r.stepInstanceId : '';
    if (!sid) continue;
    const result = String(r.result ?? 'PENDING').toUpperCase();
    resultsByStep.set(sid, [...(resultsByStep.get(sid) ?? []), result]);
  }
  const errors: string[] = [];
  const guardsOn = process.env.IPS_FLOW_GUARDS !== 'off';
  const stepPatches: Array<{ id: string; patch: Record<string, unknown> }> = [];
  for (const step of steps) {
    if (!step.id) continue;
    const ps = step.processStepId ? psById.get(String(step.processStepId)) : undefined;
    const items = step.processStepId
      ? (await inspectionItemRepo.listByProcessStep(String(step.processStepId)).catch(() => ({ items: [] }))).items
      : [];
    const hasInspection = items.length > 0;
    const recs = resultsByStep.get(String(step.id)) ?? [];
    let result = String(step.inspectionResult ?? 'PENDING').toUpperCase();
    if (hasInspection && recs.length) {
      result = recs.some((x) => x === 'FAIL')
        ? 'FAIL'
        : recs.some((x) => x === 'PENDING')
          ? 'PENDING'
          : recs.every((x) => x === 'PASS')
            ? 'PASS'
            : 'PENDING';
    }
    const isMandatory =
      guardsOn &&
      hasInspection &&
      (ps?.isMandatoryInspection === true ||
        (ps?.isMandatoryInspection == null && step.isInspectionPoint === true));
    if (isMandatory && result !== 'PASS') {
      errors.push(`${step.stepNo ?? '?'}（${step.name ?? '检验点'}）当前 ${result}`);
    }
    const patch: Record<string, unknown> = {};
    if (hasInspection && result !== String(step.inspectionResult ?? 'PENDING').toUpperCase()) {
      patch.inspectionResult = result;
    }
    if (String(step.status ?? '') !== 'DONE') patch.status = 'DONE';
    if (Object.keys(patch).length) stepPatches.push({ id: String(step.id), patch });
  }
  // 先校验、后落库：校验失败时不改动工步状态
  if (errors.length) {
    return { ok: false, message: `强制检验点未合格，不能提交工卡：${errors.join('；')}` };
  }
  for (const { id, patch } of stepPatches) {
    await stepInstanceRepo.update(id, patch).catch(() => undefined);
  }
  return { ok: true };
}

/**
 * 工卡状态变更后同步 WBS / 令号状态：
 * - 工卡对应 WBS 任务节点状态随工卡状态更新（接受→REPAIRING、提交→REPAIR_DONE）；
 * - 当令号下全部工卡都进入终态（REPAIR_DONE/CANCELLED）时，令号自动 COMPLETED（全取消则 CANCELLED），
 *   WBS 任务节点与根节点同步收口。
 */
export async function syncOrderStatusAfterCardChange(
  cardId: string,
  cardStatus: string,
): Promise<void> {
  const card = await workCardRepo.get(cardId).catch(() => null);
  if (!card) return;
  if (!card.workshopOrderId) return;
  const workshopOrderId = card.workshopOrderId;
  const [cardsRes] = await Promise.all([
    workCardRepo.listByOrder(workshopOrderId).catch(() => ({ items: [] as WorkCard[] })),
  ]);
  const cards = cardsRes.items;

  // 1) 令号收口：仅当令号下全部工卡终态（REPAIR_DONE / CANCELLED）
  await recomputeOrderStatus(workshopOrderId, cards).catch(() => undefined);

  // 2) WBS 投影：TASK 节点状态跟随工卡（含挂起/生效/召回等所有状态），
  //    PHASE/PACKAGE/GROUP/ROOT 由子节点状态向上 rollup（进行中 > 待修 > 挂起 > 待接受 > 待生效 > 终态）。
  await recomputeWbsStatuses(workshopOrderId, cards).catch(() => undefined);
}

/**
 * 令号状态收口：该令号下全部工卡终态（REPAIR_DONE/CANCELLED）时自动 COMPLETED/CANCELLED。
 * 已处终态的令号不改；返回最新/当前状态。
 */
export async function recomputeOrderStatus(
  workshopOrderId: string,
  existingCards?: WorkCard[],
): Promise<string | null> {
  const [cardsRes, order] = await Promise.all([
    existingCards
      ? Promise.resolve({ items: existingCards })
      : workCardRepo.listByOrder(workshopOrderId).catch(() => ({ items: [] as WorkCard[] })),
    workshopOrderRepo.get(workshopOrderId).catch(() => null),
  ]);
  const cards = cardsRes.items;
  if (!order?.id || cards.length === 0) return order?.status ?? null;
  if (['COMPLETED', 'CANCELLED'].includes(String(order.status))) return String(order.status);
  const allTerminal = cards.every((c) => ['REPAIR_DONE', 'CANCELLED'].includes(String(c.status)));
  if (!allTerminal) return String(order.status ?? '');
  const anyDone = cards.some((c) => String(c.status) === 'REPAIR_DONE');
  const next = anyDone ? 'COMPLETED' : 'CANCELLED';
  await workshopOrderRepo.update(workshopOrderId, { status: next }).catch(() => undefined);
  return next;
}

/**
 * 重算某令号 WBS 状态：
 * - TASK 节点：与 workCard.wbsNodeId 对应工卡状态一致；
 * - 非 TASK 汇总节点：按子节点状态 rollup（仅当与当前不同才写）。
 */
export async function recomputeWbsStatuses(
  workshopOrderId: string,
  existingCards?: WorkCard[],
): Promise<void> {
  const [nodesRes, cards] = await Promise.all([
    wbsNodeRepo.listByOrder(workshopOrderId).catch(() => ({ items: [] as WbsNode[] })),
    existingCards
      ? Promise.resolve({ items: existingCards })
      : workCardRepo.listByOrder(workshopOrderId).catch(() => ({ items: [] as WorkCard[] })),
  ]);
  const nodes = nodesRes.items;
  if (nodes.length === 0) return;
  const cardByWbsNode = new Map(
    cards.items.filter((c) => c.wbsNodeId).map((c) => [String(c.wbsNodeId), c]),
  );
  const byId = new Map<string, WbsNode>();
  for (const n of nodes) {
    if (n.id) byId.set(String(n.id), { ...n });
  }
  // TASK 同步
  for (const node of byId.values()) {
    if (node.nodeType !== 'TASK' || !node.id) continue;
    const card = cardByWbsNode.get(String(node.id));
    if (!card?.status) continue;
    if (String(node.status ?? '') !== String(card.status)) {
      await wbsNodeRepo.update(String(node.id), { status: String(card.status) }).catch(() => undefined);
      node.status = String(card.status);
    }
  }
  // 汇总节点自底向上 rollup
  // 注意：按「该节点下全部 TASK 后代」归并，空 PHASE/PACKAGE/GROUP（无 TASK 后代）不参与，
  // 避免种子/历史遗留的空分支 PENDING_ACCEPT 污染父级与 ROOT 状态。
  const childrenByParent = new Map<string, string[]>();
  for (const n of byId.values()) {
    if (n.parentId && n.id) {
      childrenByParent.set(String(n.parentId), [...(childrenByParent.get(String(n.parentId)) ?? []), String(n.id)]);
    }
  }
  const taskStatusesUnder = (id: string, seen = new Set<string>()): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const node = byId.get(id);
    if (!node) return [];
    if (node.nodeType === 'TASK') return node.status ? [String(node.status)] : [];
    const out: string[] = [];
    for (const childId of childrenByParent.get(id) ?? []) out.push(...taskStatusesUnder(childId, seen));
    return out;
  };
  const nonTask = [...byId.values()]
    .filter((n) => n.nodeType !== 'TASK' && n.id)
    .sort((a, b) => Number(b.level ?? 0) - Number(a.level ?? 0));
  for (const node of nonTask) {
    const taskStatuses = taskStatusesUnder(String(node.id));
    if (taskStatuses.length === 0) continue;
    const desired = rollupWbsStatus(taskStatuses);
    if (desired && String(node.status ?? '') !== desired) {
      await wbsNodeRepo.update(String(node.id), { status: desired }).catch(() => undefined);
      node.status = desired;
    }
  }
}

/** 生成业务编号（带时间戳与索引，保证唯一） */
export function genBizNo(prefix: string, index = 0): string {
  const ts = Date.now();
  return index === 0 ? `${prefix}-${ts}` : `${prefix}-${ts}-${index}`;
}

/**
 * 工卡编号生成：工卡前缀 + 车间令号编码（去掉车间令号前缀）+ "-" + 3 位流水
 *
 * 例：车间令号 WO-CH-202612-01、工卡前缀 WC- → WC-CH-202612-01-001
 *     （旧数据/自定义令号不带车间前缀时直接用清洗后的令号：1101 → WC-1101-001）
 *
 * 说明：旧规则取 `workshopOrderNo.slice(-4)`（如 `2-01`），同月同序号不同修理方式
 * （WO-CH-…-01 / WO-DE-…-01）会得到相同工卡号并触发工作卡唯一约束；改为保留
 * 「方式+年月+序号」的完整车间令号编码，保证跨修理方式/跨令号唯一且可追溯。
 */
export function genWorkCardNo(
  workshopOrderNo: string,
  seq: number,
  prefix = 'WC-',
  workshopPrefix = '',
): string {
  const raw = (prefix ?? '').trim().toUpperCase();
  const head = !raw ? 'WC-' : raw.endsWith('-') ? raw : `${raw}-`;
  const order = String(workshopOrderNo ?? '').trim().toUpperCase();
  const wsRaw = (workshopPrefix ?? '').trim().toUpperCase();
  let stem = order;
  if (wsRaw && stem.startsWith(wsRaw)) stem = stem.slice(wsRaw.length);
  stem = stem.replace(/^-+/, '').replace(/[^A-Z0-9-]/g, '');
  if (!stem) stem = order.replace(/[^A-Z0-9-]/g, '') || 'ORDER';
  return `${head}${stem}-${String(seq).padStart(3, '0')}`;
}
