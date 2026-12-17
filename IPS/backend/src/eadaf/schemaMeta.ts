/**
 * 由 docs/apis.json 生成的实体字段约束（仅 IPS 域）。
 * 重新生成：pnpm --filter @ips/backend run schema:meta
 */
export interface EntitySchemaMeta {
  required: string[];
  enums: Record<string, string[]>;
  types: Record<string, string>;
}

export const ENTITY_SCHEMA_META: Record<string, EntitySchemaMeta> = {
  "IPS/analytics/ActualHoursStats": {
    "required": [
      "stats_code"
    ],
    "enums": {
      "repair_type": [
        "DEPTH_OVERHAUL",
        "PARTS_REPLACEMENT",
        "SMALL_PART_REPAIR",
        "REGULAR_MAINTENANCE"
      ]
    },
    "types": {
      "stats_code": "string",
      "card_template_code": "string",
      "repair_type": "string",
      "aircraft_model": "string",
      "sample_count": "number",
      "standard_hours": "number",
      "average_actual_hours": "number",
      "max_actual_hours": "number",
      "min_actual_hours": "number",
      "variance": "number",
      "suggested_standard": "number",
      "remark": "string"
    }
  },
  "IPS/bom/BomScheme": {
    "required": [
      "productModel",
      "version",
      "versionStatus"
    ],
    "enums": {
      "versionStatus": [
        "DRAFT",
        "OBSOLETE",
        "PUBLISHED"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "productModel": "string",
      "version": "number",
      "versionStatus": "string",
      "bomNo": "string",
      "rootMaterialId": "string"
    }
  },
  "IPS/bom/BomSchemeNode": {
    "required": [
      "bomSchemeId",
      "nodeType",
      "quantity"
    ],
    "enums": {
      "nodeType": [
        "PART_LARGE",
        "PART_SMALL",
        "LANDING_GEAR",
        "PRIMARY_PART",
        "COLLABORATION",
        "MAJOR_ASSEMBLY"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "bomSchemeId": "string",
      "materialId": "string",
      "nodeType": "string",
      "quantity": "number",
      "parentId": "string",
      "nodeKind": "string",
      "refBomSchemeId": "string",
      "refBomNodeId": "string",
      "unit": "string",
      "sortOrder": "number",
      "sourceManufacturer": "string"
    }
  },
  "IPS/capacity/CapacityConfig": {
    "required": [
      "config_code"
    ],
    "enums": {},
    "types": {
      "config_code": "string",
      "workstation_id": "string",
      "standard_staff_count": "number",
      "standard_half_day_hours": "number",
      "work_hour_conversion_factor": "number",
      "auto_fill_threshold": "number",
      "is_active": "boolean",
      "remark": "string"
    }
  },
  "IPS/craft/ProcessTemplate": {
    "required": [
      "template_name"
    ],
    "enums": {
      "repair_type": [
        "DEPTH_OVERHAUL",
        "PARTS_REPLACEMENT",
        "SMALL_PART_REPAIR",
        "REGULAR_MAINTENANCE"
      ]
    },
    "types": {
      "template_code": "string",
      "template_name": "string",
      "repair_type": "string",
      "aircraft_model": "string",
      "gear_model": "string",
      "version": "string",
      "total_standard_hours": "number",
      "description": "string",
      "is_active": "boolean",
      "remark": "string"
    }
  },
  "IPS/craft/WorkCardTemplate": {
    "required": [
      "card_template_name"
    ],
    "enums": {
      "card_type": [
        "NON_KIT",
        "KIT_REQUIRED"
      ]
    },
    "types": {
      "card_template_code": "string",
      "card_template_name": "string",
      "card_type": "string",
      "standard_hours": "number",
      "skill_requirement": "string",
      "required_staff_count": "number",
      "kit_check_dimensions": "string",
      "work_step_count": "number",
      "sort_order": "number",
      "description": "string",
      "is_active": "boolean",
      "remark": "string"
    }
  },
  "IPS/inspection/InspectionItem": {
    "required": [
      "name",
      "inspectionType",
      "processStepId",
      "sortOrder"
    ],
    "enums": {
      "inspectionType": [
        "manual",
        "tolerance"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "inspectionType": "string",
      "processStepId": "string",
      "sortOrder": "number",
      "nominalValue": "number",
      "upperTolerance": "number",
      "lowerTolerance": "number",
      "unit": "string",
      "remark": "string",
      "itemCode": "string",
      "partCode": "string",
      "wbsNodeId": "string",
      "measureToolCode": "string",
      "requirePhoto": "boolean",
      "inspectionMethod": "string",
      "qualityCriteria": "string"
    }
  },
  "IPS/inspection/InspectionRecord": {
    "required": [
      "stepInstanceId",
      "inspectionItemId",
      "result"
    ],
    "enums": {
      "result": [
        "FAIL",
        "PASS",
        "PENDING"
      ]
    },
    "types": {
      "bizNo": "string",
      "stepInstanceId": "string",
      "inspectionItemId": "string",
      "measuredValue": "number",
      "result": "string",
      "defectDescription": "string",
      "imageUrls": "object",
      "equipmentId": "string",
      "inspector": "string",
      "inspectedAt": "string",
      "photoObjectId": "string",
      "workCardId": "string",
      "isManual": "boolean"
    }
  },
  "IPS/inspection/ReinspectionRecord": {
    "required": [
      "result"
    ],
    "enums": {
      "result": [
        "FAIL",
        "PASS",
        "PENDING"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardId": "string",
      "workCardPartId": "string",
      "outsourceOrderId": "string",
      "orderNo": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "result": "string",
      "inspector": "string",
      "inspectedAt": "string"
    }
  },
  "IPS/logistics/InventoryTransaction": {
    "required": [
      "transactionNo",
      "transactionType",
      "partCode",
      "quantity"
    ],
    "enums": {},
    "types": {
      "transactionNo": "string",
      "stockId": "string",
      "transactionType": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "transactionTime": "string",
      "operatorName": "string",
      "remark": "string",
      "unit": "string",
      "workCardId": "string",
      "workCardPartId": "string",
      "stockItemId": "string",
      "sourceDocType": "string",
      "sourceDocNo": "string",
      "targetStockId": "string",
      "reason": "string",
      "operatorId": "string",
      "relatedBarcode": "string"
    }
  },
  "IPS/logistics/LineStock": {
    "required": [
      "stockCode",
      "stockName"
    ],
    "enums": {},
    "types": {
      "stockCode": "string",
      "stockName": "string",
      "stockType": "string",
      "location": "string",
      "isActive": "boolean"
    }
  },
  "IPS/logistics/LineStockItem": {
    "required": [
      "stockId",
      "partCode"
    ],
    "enums": {
      "status": [
        "ISSUED",
        "CONSUMED",
        "IN_STOCK",
        "RESERVED",
        "RETURNED"
      ]
    },
    "types": {
      "stockId": "string",
      "status": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "barcode": "string",
      "sourceCardId": "string",
      "sourcePartId": "string",
      "unit": "string",
      "binCode": "string"
    }
  },
  "IPS/logistics/TraySlot": {
    "required": [
      "templateId"
    ],
    "enums": {},
    "types": {
      "templateId": "string",
      "partCode": "string",
      "slotStatus": "string",
      "sortOrder": "number",
      "materialId": "string",
      "instanceNo": "number",
      "slotCode": "string",
      "hotZone": "string",
      "required": "boolean"
    }
  },
  "IPS/logistics/TrayTemplate": {
    "required": [
      "templateCode"
    ],
    "enums": {
      "status": [
        "DRAFT",
        "ENABLED",
        "DISABLED"
      ]
    },
    "types": {
      "templateCode": "string",
      "status": "string",
      "templateName": "string",
      "workstationType": "string",
      "photoObjectId": "string",
      "bopSchemeId": "string",
      "materialClassId": "string"
    }
  },
  "IPS/master/Material": {
    "required": [
      "materialNo",
      "nodeType",
      "independentRepair"
    ],
    "enums": {
      "nodeType": [
        "PART_LARGE",
        "PART_SMALL",
        "LANDING_GEAR",
        "PRIMARY_PART",
        "COLLABORATION",
        "MAJOR_ASSEMBLY"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "materialNo": "string",
      "nodeType": "string",
      "independentRepair": "boolean",
      "outsourceType": "string",
      "outsourceParty": "string",
      "binCode": "string",
      "industryCode": "string",
      "manufacturer": "string",
      "unit": "string",
      "spec": "string",
      "modelNo": "string",
      "tagCodes": "string",
      "seriesId": "string",
      "enabled": "boolean"
    }
  },
  "IPS/master/MaterialSeries": {
    "required": [
      "seriesCode"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "seriesCode": "string",
      "seriesName": "string",
      "baseNo": "string",
      "category": "string",
      "enabled": "boolean"
    }
  },
  "IPS/master/MaterialSubstitution": {
    "required": [
      "substitutionNo"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "substitutionNo": "string",
      "fromMaterialId": "string",
      "toMaterialId": "string",
      "relationType": "string",
      "scopeModel": "string",
      "scopeBatch": "string",
      "effectiveFrom": "string",
      "effectiveTo": "string",
      "approvalNo": "string",
      "enabled": "boolean"
    }
  },
  "IPS/master/MaterialTag": {
    "required": [
      "tagCode",
      "tagName"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "tagCode": "string",
      "tagName": "string",
      "tagGroup": "string",
      "exclusive": "boolean",
      "color": "string",
      "sortOrder": "number",
      "enabled": "boolean"
    }
  },
  "IPS/master/MeasurementEquipment": {
    "required": [
      "name",
      "serialNo",
      "status"
    ],
    "enums": {
      "status": [
        "fault",
        "normal",
        "pending_calibration"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "model": "string",
      "serialNo": "string",
      "status": "string",
      "calibrationDate": "string",
      "calibrationCycle": "number",
      "remark": "string",
      "connectionParams": "string",
      "deviceType": "string"
    }
  },
  "IPS/master/Product": {
    "required": [
      "productNo"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "productNo": "string",
      "model": "string",
      "batchSerial": "string",
      "historyBookNo": "string"
    }
  },
  "IPS/master/RepairResource": {
    "required": [
      "resourceNo",
      "resourceType"
    ],
    "enums": {
      "resourceType": [
        "GAUGE",
        "TOOLING",
        "EQUIPMENT",
        "CONSUMABLE",
        "REPAIR_METHOD"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "resourceNo": "string",
      "resourceType": "string",
      "defaultWorkstationId": "string"
    }
  },
  "IPS/master/Workstation": {
    "required": [
      "stationNo",
      "areaType",
      "dailyLoadHours",
      "pipelineCapacityFactor",
      "enabled"
    ],
    "enums": {
      "areaType": [
        "TEST",
        "WASH",
        "STORAGE",
        "ASSEMBLY",
        "EXCEPTION",
        "ROUGH_WASH",
        "DISASSEMBLY",
        "FAULT_REPAIR"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "stationNo": "string",
      "areaType": "string",
      "dailyLoadHours": "number",
      "pipelineCapacityFactor": "number",
      "enabled": "boolean",
      "stationType": "string",
      "location": "string",
      "ipAddress": "string",
      "lineZone": "string",
      "measurementHost": "string",
      "measurementPort": "number"
    }
  },
  "IPS/monitor/AlertRecord": {
    "required": [
      "alert_code",
      "alert_content"
    ],
    "enums": {
      "alert_type": [
        "OVERLOAD",
        "BOTTLENECK",
        "DELAY_RISK",
        "KIT_SHORTAGE",
        "RESOURCE_CONFLICT"
      ],
      "alert_level": [
        "LOW",
        "HIGH",
        "NORMAL",
        "URGENT"
      ]
    },
    "types": {
      "alert_code": "string",
      "alert_type": "string",
      "alert_level": "string",
      "source_entity_code": "string",
      "alert_content": "string",
      "alert_time": "string",
      "is_resolved": "boolean",
      "resolution": "string",
      "remark": "string"
    }
  },
  "IPS/process/BopOperationEdge": {
    "required": [
      "bopSchemeId",
      "fromNodeId",
      "toNodeId",
      "edgeType"
    ],
    "enums": {
      "edgeType": [
        "FAIL",
        "PASS",
        "NORMAL",
        "REWORK"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "bopSchemeId": "string",
      "fromNodeId": "string",
      "toNodeId": "string",
      "edgeType": "string"
    }
  },
  "IPS/process/BopOperationNode": {
    "required": [
      "bopSchemeId",
      "nodeNo",
      "operationId",
      "sortOrder"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "bopSchemeId": "string",
      "nodeNo": "string",
      "operationId": "string",
      "materialId": "string",
      "sortOrder": "number"
    }
  },
  "IPS/process/BopScheme": {
    "required": [
      "productModel",
      "repairMethod",
      "version",
      "versionStatus"
    ],
    "enums": {
      "repairMethod": [
        "CHECK",
        "DETECT",
        "OIL_SEAL",
        "OVERHAUL",
        "TROUBLESHOOT"
      ],
      "versionStatus": [
        "DRAFT",
        "OBSOLETE",
        "PUBLISHED"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "productModel": "string",
      "batchSerial": "string",
      "repairMethod": "string",
      "version": "number",
      "versionStatus": "string",
      "bomSchemeId": "string",
      "clonedFromId": "string"
    }
  },
  "IPS/process/ProcessOperation": {
    "required": [
      "operationNo",
      "version",
      "versionStatus",
      "category",
      "kitRequired"
    ],
    "enums": {
      "versionStatus": [
        "DRAFT",
        "OBSOLETE",
        "PUBLISHED"
      ],
      "category": [
        "ROUTINE",
        "TEMPORARY",
        "NON_ROUTINE"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "operationNo": "string",
      "version": "number",
      "versionStatus": "string",
      "category": "string",
      "standardHours": "number",
      "prepareHours": "number",
      "assistHours": "number",
      "kitRequired": "boolean",
      "defaultWorkstationId": "string"
    }
  },
  "IPS/process/ProcessOperationMaterial": {
    "required": [
      "operationId",
      "materialId",
      "quantity",
      "kitCheck"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "operationId": "string",
      "materialId": "string",
      "quantity": "number",
      "kitCheck": "boolean",
      "unit": "string"
    }
  },
  "IPS/process/ProcessStep": {
    "required": [
      "operationId",
      "stepNo",
      "sortOrder",
      "isInspectionPoint",
      "isMandatoryInspection"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "operationId": "string",
      "stepNo": "string",
      "sortOrder": "number",
      "isInspectionPoint": "boolean",
      "isMandatoryInspection": "boolean",
      "inspectionSpec": "string",
      "standardHours": "number"
    }
  },
  "IPS/process/ProcessStepEdge": {
    "required": [
      "fromStepId",
      "toStepId",
      "edgeType"
    ],
    "enums": {
      "edgeType": [
        "FAIL",
        "PASS",
        "NORMAL",
        "REWORK"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "fromStepId": "string",
      "toStepId": "string",
      "edgeType": "string"
    }
  },
  "IPS/production/BomInstance": {
    "required": [
      "workshopOrderId"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workshopOrderId": "string",
      "bomSchemeId": "string",
      "frozenSchemeVersion": "number"
    }
  },
  "IPS/production/BomInstanceNode": {
    "required": [
      "bomInstanceId",
      "nodeType",
      "quantity"
    ],
    "enums": {
      "nodeType": [
        "PART_LARGE",
        "PART_SMALL",
        "LANDING_GEAR",
        "PRIMARY_PART",
        "COLLABORATION",
        "MAJOR_ASSEMBLY"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "bomInstanceId": "string",
      "parentId": "string",
      "materialId": "string",
      "nodeType": "string",
      "quantity": "number",
      "occurrencePath": "string",
      "refSchemeId": "string",
      "depth": "number",
      "unit": "string"
    }
  },
  "IPS/production/BopInstance": {
    "required": [
      "workshopOrderId",
      "bopSchemeId",
      "frozenSchemeVersion"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workshopOrderId": "string",
      "bopSchemeId": "string",
      "frozenSchemeVersion": "number",
      "bomInstanceId": "string"
    }
  },
  "IPS/production/FactoryOrder": {
    "required": [
      "factoryOrderNo"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "factoryOrderNo": "string",
      "aircraftRef": "string",
      "source": "string",
      "model": "string",
      "historyBookNo": "string",
      "extInfo": "string",
      "syncedAt": "string",
      "historyBookObjectId": "string",
      "historyBookFileName": "string"
    }
  },
  "IPS/production/OperationInstance": {
    "required": [
      "bopInstanceId",
      "processOperationId",
      "isRoutine"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "bopInstanceId": "string",
      "processOperationId": "string",
      "sourceNodeNo": "string",
      "isRoutine": "boolean"
    }
  },
  "IPS/production/RepairRecord": {
    "required": [
      "recordNo",
      "repairMethod"
    ],
    "enums": {
      "status": [
        "ON_HOLD",
        "PENDING",
        "CANCELLED",
        "COMPLETED",
        "IN_PROGRESS"
      ]
    },
    "types": {
      "bizNo": "string",
      "status": "string",
      "name": "string",
      "remark": "string",
      "recordNo": "string",
      "workCardId": "string",
      "partCode": "string",
      "repairMethod": "string",
      "repairDate": "string",
      "equipmentTooling": "string",
      "process": "string",
      "conclusion": "string",
      "defectDescription": "string",
      "responsiblePerson": "string"
    }
  },
  "IPS/production/ScrapRecord": {
    "required": [
      "scrapNo",
      "quantity"
    ],
    "enums": {},
    "types": {
      "scrapNo": "string",
      "workCardId": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "scrapReason": "string",
      "scrapTime": "string",
      "scrapCategory": "string"
    }
  },
  "IPS/production/SingleUnitPlan": {
    "required": [
      "workshopOrderId"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workshopOrderId": "string"
    }
  },
  "IPS/production/StepInstance": {
    "required": [
      "operationInstanceId",
      "isInspectionPoint",
      "status"
    ],
    "enums": {
      "status": [
        "DONE",
        "PENDING",
        "SKIPPED",
        "IN_PROGRESS"
      ],
      "inspectionResult": [
        "FAIL",
        "PASS",
        "PENDING"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "operationInstanceId": "string",
      "processStepId": "string",
      "stepNo": "string",
      "isInspectionPoint": "boolean",
      "status": "string",
      "inspectionResult": "string"
    }
  },
  "IPS/production/WorkCard": {
    "required": [
      "workCardNo",
      "workshopOrderId",
      "operationInstanceId",
      "status",
      "isRoutine",
      "kitRequired",
      "priority",
      "occupiesPipeline"
    ],
    "enums": {
      "status": [
        "CANCELLED",
        "REPAIRING",
        "REPAIR_DONE",
        "KIT_SUSPENDED",
        "LOAD_SUSPENDED",
        "PENDING_ACCEPT",
        "PENDING_REPAIR",
        "PENDING_EFFECTIVE"
      ],
      "priority": [
        "URGENT",
        "ROUTINE",
        "NON_ROUTINE"
      ],
      "plannedHalfDay": [
        "AM",
        "PM"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardNo": "string",
      "workshopOrderId": "string",
      "operationInstanceId": "string",
      "bopInstanceId": "string",
      "status": "string",
      "isRoutine": "boolean",
      "kitRequired": "boolean",
      "priority": "string",
      "workstationId": "string",
      "pipelineOrder": "number",
      "occupiesPipeline": "boolean",
      "plannedDate": "string",
      "plannedHalfDay": "string",
      "standardHours": "number",
      "selectedHours": "number",
      "actualHours": "number",
      "acceptedAt": "string",
      "repairStartedAt": "string",
      "repairFinishedAt": "string",
      "progress": "number",
      "qualifiedCount": "number",
      "unqualifiedCount": "number",
      "acceptOperatorName": "string",
      "stationType": "string",
      "wbsNodeId": "string",
      "processCode": "string",
      "processResources": "string"
    }
  },
  "IPS/production/WorkCardEdge": {
    "required": [
      "fromWorkCardId",
      "toWorkCardId",
      "edgeType",
      "isMandatory"
    ],
    "enums": {
      "edgeType": [
        "FAIL",
        "PASS",
        "NORMAL",
        "REWORK"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "fromWorkCardId": "string",
      "toWorkCardId": "string",
      "edgeType": "string",
      "isMandatory": "boolean"
    }
  },
  "IPS/production/WorkCardKitRequirement": {
    "required": [
      "workCardId",
      "dimension",
      "satisfied"
    ],
    "enums": {
      "dimension": [
        "PERSON",
        "MATERIAL",
        "EQUIPMENT"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardId": "string",
      "dimension": "string",
      "materialId": "string",
      "outsourcingId": "string",
      "satisfied": "boolean"
    }
  },
  "IPS/production/WorkCardOutsourcing": {
    "required": [
      "workCardId",
      "status"
    ],
    "enums": {
      "status": [
        "ISSUED",
        "ACCEPTED",
        "RETURNED",
        "CANCELLED",
        "IN_PROGRESS"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardId": "string",
      "materialId": "string",
      "status": "string",
      "issuedAt": "string",
      "returnedAt": "string",
      "acceptedAt": "string",
      "orderNo": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "operatorName": "string",
      "outsourceParty": "string"
    }
  },
  "IPS/production/WorkCardPart": {
    "required": [
      "workCardId",
      "partCode",
      "partName"
    ],
    "enums": {
      "status": [
        "PENDING",
        "REPAIRED",
        "SCRAPPED",
        "COMPLETED",
        "PROCESSING"
      ]
    },
    "types": {
      "workCardId": "string",
      "status": "string",
      "partCode": "string",
      "partName": "string",
      "quantity": "number",
      "disposalResult": "string",
      "barcode": "string",
      "remark": "string",
      "suggestedDisposal": "string",
      "category": "string",
      "scanBarcode": "string",
      "logisticsStatus": "string",
      "stockItemId": "string",
      "model": "string"
    }
  },
  "IPS/production/WorkCardTask": {
    "required": [
      "workCardId",
      "singleUnitPlanId",
      "wbsOrder"
    ],
    "enums": {
      "plannedHalfDay": [
        "AM",
        "PM"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardId": "string",
      "singleUnitPlanId": "string",
      "plannedDate": "string",
      "plannedHalfDay": "string",
      "wbsOrder": "number"
    }
  },
  "IPS/production/WorkshopOrder": {
    "required": [
      "workshopOrderNo",
      "factoryOrderId",
      "productId",
      "repairMethod",
      "status"
    ],
    "enums": {
      "repairMethod": [
        "CHECK",
        "DETECT",
        "OIL_SEAL",
        "OVERHAUL",
        "TROUBLESHOOT"
      ],
      "status": [
        "CREATED",
        "RELEASED",
        "CANCELLED",
        "COMPLETED",
        "IN_PROGRESS"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workshopOrderNo": "string",
      "factoryOrderId": "string",
      "productId": "string",
      "repairMethod": "string",
      "bopSchemeId": "string",
      "planStartDate": "string",
      "planEndDate": "string",
      "status": "string"
    }
  },
  "IPS/schedule/ScheduleConfig": {
    "required": [
      "configKey",
      "includeSaturday",
      "includeSunday",
      "amStart",
      "amEnd",
      "pmStart",
      "pmEnd",
      "pipelineCapacityFactor",
      "effectiveLookaheadSlots",
      "preferHistoricalMedian"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "configKey": "string",
      "includeSaturday": "boolean",
      "includeSunday": "boolean",
      "amStart": "string",
      "amEnd": "string",
      "pmStart": "string",
      "pmEnd": "string",
      "pipelineCapacityFactor": "number",
      "effectiveLookaheadSlots": "number",
      "preferHistoricalMedian": "boolean"
    }
  },
  "IPS/schedule/WorkCardPlanSlot": {
    "required": [
      "workCardId",
      "slotDate",
      "halfDay",
      "hours",
      "seq"
    ],
    "enums": {
      "halfDay": [
        "AM",
        "PM"
      ]
    },
    "types": {
      "workstationId": "string",
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workCardId": "string",
      "slotDate": "string",
      "halfDay": "string",
      "hours": "number",
      "seq": "number"
    }
  },
  "IPS/schedule/WorkHourMedian": {
    "required": [
      "productModel",
      "repairMethod",
      "processOperationId",
      "medianHours",
      "sampleCount"
    ],
    "enums": {
      "repairMethod": [
        "CHECK",
        "DETECT",
        "OIL_SEAL",
        "OVERHAUL",
        "TROUBLESHOOT"
      ]
    },
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "productModel": "string",
      "repairMethod": "string",
      "processOperationId": "string",
      "medianHours": "number",
      "sampleCount": "number",
      "lastCalculatedAt": "string"
    }
  },
  "IPS/schedule/WorkstationCapacity": {
    "required": [
      "workstationId",
      "effectiveFrom",
      "dailyLoadHours"
    ],
    "enums": {},
    "types": {
      "bizNo": "string",
      "name": "string",
      "remark": "string",
      "workstationId": "string",
      "effectiveFrom": "string",
      "dailyLoadHours": "number",
      "amHours": "number",
      "pmHours": "number",
      "pipelineCapacityFactor": "number"
    }
  },
  "IPS/scheduling/PlanVersion": {
    "required": [
      "version_code",
      "version_name"
    ],
    "enums": {
      "plan_type": [
        "EXECUTION",
        "INSERTION",
        "RESCHEDULE",
        "PRE_SCHEDULE"
      ],
      "status": [
        "DRAFT",
        "COMPLETED",
        "EXECUTING",
        "PUBLISHED",
        "SUPERSEDED"
      ]
    },
    "types": {
      "version_code": "string",
      "version_name": "string",
      "plan_type": "string",
      "status": "string",
      "planning_horizon_start": "string",
      "planning_horizon_end": "string",
      "version_notes": "string",
      "adjustment_reason": "string",
      "created_by": "string",
      "created_at": "string"
    }
  },
  "IPS/scheduling/SchedulePlan": {
    "required": [
      "plan_code",
      "plan_name"
    ],
    "enums": {
      "plan_type": [
        "EXECUTION",
        "INSERTION",
        "RESCHEDULE",
        "PRE_SCHEDULE"
      ],
      "status": [
        "DRAFT",
        "COMPLETED",
        "EXECUTING",
        "PUBLISHED",
        "SUPERSEDED"
      ]
    },
    "types": {
      "plan_code": "string",
      "plan_name": "string",
      "plan_type": "string",
      "status": "string",
      "workstation_id": "string",
      "time_slot": "string",
      "total_hours_planned": "number",
      "total_hours_actual": "number",
      "load_rate": "number",
      "is_conflict": "boolean",
      "remark": "string"
    }
  },
  "IPS/service/AgvTask": {
    "required": [
      "taskNo",
      "fromStation",
      "toStation"
    ],
    "enums": {
      "status": [
        "FAILED",
        "PENDING",
        "RUNNING",
        "CANCELLED",
        "COMPLETED"
      ]
    },
    "types": {
      "taskNo": "string",
      "status": "string",
      "fromStation": "string",
      "toStation": "string",
      "workCardId": "string",
      "action": "string",
      "carrierInfo": "string"
    }
  },
  "IPS/service/CallType": {
    "required": [
      "typeCode",
      "typeName"
    ],
    "enums": {},
    "types": {
      "typeCode": "string",
      "typeName": "string",
      "enabled": "boolean",
      "soundEnabled": "boolean",
      "soundKey": "string",
      "roleIds": "string",
      "lightColor": "string"
    }
  },
  "IPS/service/NotificationLog": {
    "required": [
      "callType"
    ],
    "enums": {
      "status": [
        "PENDING",
        "TIMEOUT",
        "ACCEPTED",
        "CANCELLED",
        "COMPLETED"
      ]
    },
    "types": {
      "callType": "string",
      "status": "string",
      "callContent": "string",
      "callTime": "string",
      "isResponded": "boolean",
      "remark": "string",
      "workstationId": "string",
      "callerName": "string",
      "acceptedBy": "string",
      "acceptedAt": "string",
      "completedAt": "string"
    }
  },
  "IPS/wbs/WbsNode": {
    "required": [
      "code",
      "name",
      "level",
      "nodeType",
      "workshopOrderId"
    ],
    "enums": {
      "nodeType": [
        "ROOT",
        "TASK",
        "GROUP",
        "PHASE",
        "PACKAGE"
      ],
      "status": [
        "CANCELLED",
        "REPAIRING",
        "REPAIR_DONE",
        "KIT_SUSPENDED",
        "LOAD_SUSPENDED",
        "PENDING_ACCEPT",
        "PENDING_REPAIR",
        "PENDING_EFFECTIVE"
      ]
    },
    "types": {
      "code": "string",
      "name": "string",
      "level": "number",
      "nodeType": "string",
      "parentId": "string",
      "mpath": "string",
      "sortOrder": "number",
      "workshopOrderId": "string",
      "singleUnitPlanId": "string",
      "workstationId": "string",
      "workCardTaskId": "string",
      "operationInstanceId": "string",
      "isRoutine": "boolean",
      "isMaterialBundle": "boolean",
      "status": "string",
      "remark": "string",
      "processName": "string",
      "processDescription": "string",
      "estimatedMinutes": "number",
      "workstationType": "string",
      "processCode": "string",
      "processResources": "string"
    }
  }
} as const;
