# 真实接口接入与联调

最后更新于 2026-12-28。

## 2026-12-28 缴库接收按申请整单确认

依据 [OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.shipping.1` 版所含 `2026-12-28.receiving.2` 规则，路径相对 `/api/v1/business/nari-logistics`。PDA 与后端联调待验证。

1. 扫车和扫箱统一调用 `GET /receiving/tasks`，传 `scope=APPLICATION` 和 `scanCode`。有 `applicationChoices` 时在接收页选一张，保留原扫码和范围，增加文本 `applicationId` 重查。仅首次成功查询明确无申请、无候选且明细为空时才按原送达流程另查运输任务。指定申请失效或查询错误不回退。
2. `object` 是实扫对象，`task.object` 是原申请对象。扫车可定位原整车申请和当前装载的待收箱所属申请，须核实车外箱。整单展示固定 `boxes` 和 `materials`，核对箱码、明细 ID、状态和汇总。确认须满足 `task.eligibility.allowed=true` 且 `pendingBoxDetailIds` 非空，与所有 `PENDING` 箱的 `warehouseRecordBoxId` 逐一对应。
3. 人工确认只调用一次 `POST /receiving/confirm`。传新 `requestId`、`applicationId`、`version=task.version`、实扫 `object` 的 `containerType` 与 `containerCode`、原序完整的文本 `pendingBoxDetailIds`。可选 `remark` 去除首尾空白后最多 500 字。申请接收不传 `taskId`、`scope` 或 `scanCode`。核对回执的请求号、申请 ID、实扫对象、递增版本、处理时间及 `affectedCount=pendingBoxCount`。
4. 409 未提供结构化字段区分普通冲突与结果待核查。保留原请求，携原扫码和申请 ID 只读重查。当前范围不能证明原请求已结束，员工须核实后台结果后方可清除记录并重新扫码。超时、断网、5xx 或回执不一致时保留原请求，手动重试沿用原参数。旧版独立整单接口的未决请求只核实，不跨接口重放。旧版逐箱待核实记录仅重放已发的一笔。
5. 接收成功后仍询问是否解绑。员工选择确认才调用 `POST /receiving/confirm-vehicle-release`，传新 UUID 和成功接收的 `receivingRequestId`。

## 2026-12-28 板件扫码确认转箱

[OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.transfer.1` 增加 `POST /api/v1/business/nari-logistics/boxes/bindings/transfer-by-codes`。按配套后端版本发布，现场联调待验证。当前仅适配板件扫码绑箱。

- `GET /panels` 和拼板候选按 `currentBoxCode` 区分归属。纯新增保留 `bind-by-codes`。含其他箱板件时，预览传 `requestId`、`boxCode`、`version`、有序 `items`，仅转入项带 `fromBoxCode`，新增项省略该字段。
- 收到 `CONFIRMATION_REQUIRED` 时校验目标、原箱、逐件明细和顺序，展示 `message` 及 `mixed` 对应的确认按钮。确认传新请求标识、原始快照、`confirmationToken`、`confirmTransfer=true` 和明确的 `confirmMixed`。凭据仅在内存中使用。
- 转箱成功回执是扁平结构，按 `SUCCESS`、`requestId`、`boxCode`、`version`、`affectedCount`、`materialQuantity` 校验。409 后须手动重查并重新预览。超时或 503 只允许原阶段、原请求重试。旧后端缺少接口时保留草稿，禁止分步解绑重绑。详见[业务 SPEC 第 4.1 节](industrial-mobile-business-spec.md#41-板件确认转箱)。

## 2026-12-28 运输目标功能区、装车统计与地标状态

依据 [OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.zone.1` 版，以下路径相对 `/api/v1/business/nari-logistics`。

- `GET /logistics/options` 和 `GET /warehouse-logistics/options` 的 `destinations[].location` 与返回的 `recommendedDestination` 都必须包含 `storageCode`、`storageName`。按 `floorCode`、`storageCode`、`locationCode` 逐级定位，展示对应名称。保留物理区域 `areaCode`、`areaName`。缺少功能区或推荐信息与候选不符时提示重扫。呼叫空载具仍按物理区域选起点。
- 两个发起页面的目标刷新和车位关系以本文“发起物流任务与缴库发起”一节为准。
- `GET /loading/boxes` 读取 `data.box.materialQuantity` 和 `data.box.orderNos`，与料箱绑车共用统计规则。只汇总已配对箱，空箱按 0 件、空订单列表计入箱数。删除或清空时即时重算。无需追加查箱请求，`POST /loading/batch-load` 的报文不变。
- `GET /locations/status` 仅显示 `FREE` 和 `OCCUPIED`。仅 `FREE`、`free=true` 且无绑定信息时显示空闲。旧状态或标志矛盾时显示占用并保持只读。释放仍按整层原始记录校验直接绑定及版本。

## 2026-12-28 缴库申请结果核实

按《PDA 缴库申请结果处理说明》和本地 OpenAPI 2.0.1，单箱及整车使用 `POST /warehouse-applications/submit`，多箱使用 `POST /warehouse-applications/batch-submit`。仅 HTTP 200、业务码 0、回执请求号与原请求号相同、申请单号非空且 SAP 单号数组非空并逐项有效时直接确认成功。兼容字段 `wmsPendingCreated` 和处理时间不影响判断。

- 原请求按账号及环境保存，包含端点、原顺序、版本和箱车范围。未决时保留 POST 响应体和 `traceId`。普通参数校验失败提示修正。409、503 未在这两个 POST 的 OpenAPI 响应中逐项列出，收到后自动只读查询一次，不按状态码或消息解除保护。
- 查询使用完整路径 `GET /api/v1/business/nari-operation-record`，由客户端编码 `requestId`、`eventType=nari_warehouse_applications_submit`、`page=1`、`size=2`。单箱、整车和多箱使用相同事件名。只接受 HTTP 200、业务码 0、`total=1` 且唯一一条记录的请求号和事件名均匹配。
- 进入或恢复缴库申请页时，以原账号及环境逐笔查询单箱、整车和多箱历史请求，兼容旧版单条缓存。扫描原车、原箱或载有原箱的其他料车时先核实，同一页面内并发核实同一请求只发一次 GET。确认 `SAP_REJECTED` 后仅移除该请求对应的料车和料箱保护。查询期间可正常提交无关申请。重新申请需重读资格及版本，由员工确认后使用新请求号。
- `afterState`、`resultSnapshot` 是 JSON 字符串，内部结构需随后端升级回归。前者提供 `status` 和 `reason`。仅 `SUCCEEDED` 才解析后者，按提交回执的同一规则核对。禁止记录或向员工展示整条操作记录。
- SAP 明确拒绝或建单前失败按[业务 SPEC 第 19 节](industrial-mobile-business-spec.md)结束该笔并重扫。部分受理、结果未知、仅 SAP 成功检查点、查询异常或身份无法确定时继续保护整批。操作记录查询需向 PDA 账号授权，查询失败不会触发 POST。请求号冲突需人工核对账号及原请求体。若后台确需续办，须复用原账号、接口、请求号和完整原请求体，PDA 核实按钮不执行续办。

## 2026-12-28 料箱绑车待绑汇总

按 [OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.boxfree.3` 版，`GET /vehicles/direct-bindings/box-candidates` 在 `data.box` 中必返非负整数 `materialQuantity` 和字符串数组 `orderNos`。空箱返回 `0` 和 `[]`。若允许绑定但缺少统计字段，提示数据不完整，本次不加入清单。

仅对已加入本次待绑列表的箱累加板件数，生产订单号按文本去除首尾空白，忽略空白项并跨箱去重。换绑待确认时不计入。前端不逐箱另查明细，提交报文不增加统计字段。已绑统计仍由 `GET /vehicles/load-summary` 提供，成功后刷新涉及的料车。

## 2026-12-28 发起物流任务与缴库发起

普通运输与缴库发起按 [OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.shipping.1` 核对。下列路径相对 `/api/v1/business/nari-logistics`。两个页面须与返回 `requiresVehicleScan` 和组合查询快照的后端配套上线。

| 操作 | 发起物流任务 | 缴库发起 |
| --- | --- | --- |
| 查询起点或组合 | `GET /logistics/options` | `GET /warehouse-logistics/options`，同次返回料箱及物料汇总 |
| 提交 | `POST /logistics/tasks`，指定 `originLocationCode` 和 `destinationMode=SPECIFIED` | `POST /warehouse-logistics/tasks`，位置或组合查询用 `scanType=LOCATION` 和当前起点 `scanCode` |

1. 两个页面均可首扫库位或料车，传 `scanCode` 查询各自的 options，响应须匹配本次库位或料车。起点查询返回 400、404、409 或 422 时，用只读 `GET /locations/container-candidates?scanCode=…` 核实是否为尚无位置的料车。只有身份一致的料车可进入待补扫库位状态。网络失败、认证失败或服务异常不推断空闲。
   - 后续新码先用同一只读容器查询区分料车和库位。只有明确返回 404（无匹配容器）才转为库位查询，实际起点仍须由 options 确认。已知当前车码或库位码直接刷新。料箱、重码和异常结果不替换原组合。容器的绑定资格不代表运输资格。
   - 每次扫库位重新查询候选。保留实扫料车时传 `scanCode=当前库位` 与 `vehicleCode=实扫料车`，仅系统带出料车时按新库位重新识别。补扫或重扫料车也须按当前组合刷新。前端不提交绑定、解绑或换绑。
2. 缴库发起单扫已定位料车或从整车申请带入时按车号查询，直接提交用 `scanType=VEHICLE` 和车号。补扫或重扫按当前组合查缴库候选与箱明细。空位须返回 `boxes=[]` 和 `totalMaterialQuantity=0`。两个页面的空库位均以 `requiresVehicleScan=true` 且无 `object` 为准，允许预选，禁止提交。只按 `locationCode` 保留仍可选的目标。
3. 仅在员工发起时调用对应的 tasks。`object` 只传 `containerType`、`containerCode`，`version` 取最新 `object.version`，指定 `destinationLocationCode`。车位组合查询后必须原样传回同次响应的 64 字符 `bindingSnapshot`。后端在同一事务核对预占、校正车位关系和创建任务，失败回滚。
4. 409 丢弃本次请求，人工刷新后重新选点，以新 UUID 提交。结果未知仅允许手动重试原 UUID 和原报文，不重新计算版本或快照。PDA 实机与真实服务联调待验证。

## 2026-12-28 地标查询释放库位

本次对照 [OpenAPI 2.0.1](nari-logistics.openapi.json) 的 `2026-12-28.local.1` 候选版。新增能力尚待联合评审、冻结和部署核验。以下路径相对 `/api/v1/business/nari-logistics`。

- `GET /locations/status` 的整层记录提供 `locationCode`、`containerCode` 和 `bindingVersion`。仅 `OCCUPIED` 且容器编码非空、绑定版本为 64 位小写十六进制字符串时可释放。传感器有物不代表存在直接绑定。区域查询不覆盖整层的占用信息。
- 打开确认框时保留本次请求标识和所选行的绑定版本。选择“是”后调用 `POST /locations/unbind-by-location`，只传 `requestId`、`locationCode`、`bindingVersion`。不会调用 `GET /locations/containers`，也不回退到 `POST /locations/unbind-container`。位置绑定等其他页面沿用原接口。
- 回执需匹配原请求且 `affectedCount=1`、`processedTime` 有效。成功后重查当前楼层与范围，不推定地标一定空闲。409 时废弃旧请求，刷新后由用户重新确认。超时或回执异常时保留原报文，仅手动重试。

## PDA 增量接口

本轮参考《PC工作台与PDA前端接口对接说明》第 3 至 6 节，快速运输按下方最新规则对接。以下三个路径均相对 `/api/v1/business/nari-logistics`，已收录在本地候选版。部署前在隔离环境的 `/v3/api-docs/frontend-runtime` 核对实现。失败展示接口原因，错误对象保留 traceId，生产端不回退模拟数据。

| 接口 | 使用方式 |
| --- | --- |
| GET /boxes/details | 传 boxCode。新菜单由后台在常规作业下配置 MOBILE 路径 `/pages/box-query/index`、图标 `package-open`，按角色授权。 |
| GET /vehicles/load-summary | 传 vehicleCode。装卸与料箱直接关系变更后刷新，换车同时更新新旧车。 |
| POST /warehouse-applications/batch-submit | 缴库申请每次扫码统一查询 GET /warehouse-applications/objects。整车或一箱使用原 POST /warehouse-applications/submit。两箱及以上确认前逐箱复核 objects，整批只提交一次，传 requestId 和 boxes，每箱只传 boxCode、version。缴库页不再补扫板件或提交绑箱。 |

### 快速运输

首扫库位或料车，补扫或重扫时重新获取候选，详见上方“发起物流任务与缴库发起”。整车发货选择“是”后按回执车号自动查询一次，未定位则保留车号补扫库位。员工点击目标才建单，最终料车与发货车一致时才带入 `shippingNo`。

## 2026-12-10 地标区域与四楼入库

该次契约为 `2026-12-10.landmark-area.production.1`。文档标记后端已部署，并已用生产同镜像在隔离环境验证区域筛选。PDA 联调待验收。

- 地标看板按当前楼层（`floorNumber=1～4`）和地标范围（`scope=ALL/STANDARD`）读取 `GET /api/v1/business/nari-logistics/locations/status`。新增可选的 `areaCode` 精确匹配区域，省略或留空时查询该层全部区域。条件在分页前生效。每页最多 100 条，整层展示需要自动读取到最后一页。
- PDA 先用整层查询取得地标和状态，再用 `GET /api/v1/business/nari-floor` 取得楼层 ID，调用 `GET /api/v1/business/nari-area` 按 `floorId` 读取启用区域的编码和名称。每个区域按相同楼层、范围和 `areaCode` 查询状态，以 `locationId` 匹配整层结果。未匹配或匹配多个区域的地标归入楼层分组。区域查询失败仍展示整层地标。PDA 账号对基础资料接口的读取权限待联调。
- 四楼单箱和批量入库成功后，后端立即解除本次板件与箱的关系。箱车关系由独立操作处理，员工确认后可解绑原料车与库位。仅启用 ASS 同步的地标创建交接待办，其余入库记录的 `syncStatus=NOT_REQUIRED` 表示“无需同步”，补发返回 HTTP 409。入库历史支持按此状态筛选。PDA 现有入库记录页的中文映射与筛选选项待适配。
- 新增 `/api/v1/business/nari-logistics/ass-handover-config`，GET 查询 ASS 交接配置，PUT 保存配置。配置保存与 PDA 入库提交是独立操作。

## 2026-12-09 缴库待接收按箱不予上架

该次契约为 `2026-12-09.not-shelving-box-selection.1`。PDA 用 `GET /receiving/not-shelving/options` 按申请读取剩余箱及其资格。新操作从返回值取 `warehouseRecordBoxId`，按申请分组传入 `boxDetailIds`。单笔和跨申请最多共选 1000 箱，超时重试使用原 UUID 和完整原请求。12 月 10 日契约已将这些接口标记为生产已部署、待前端验收。[本地接口契约](nari-logistics.openapi.json)

## 2026-11-25 接口增量

该次接入契约为 `2026-11-25.receiving-v97.2`。以下路径相对 `/api/v1/business/nari-logistics`。

- 运输单管理使用 `GET /logistics/tasks/unfinished` 分页查询，按 `taskId` 更新状态、运输单版本及两项操作资格。确认取消或继续时使用当前行的 `version`。写请求收到 HTTP 409 版本冲突后清除该请求，刷新清单，再次确认时生成新 UUID。超时或断网时取消按原 UUID 查询取消回执，继续以原请求体重放 `POST /logistics/tasks/{taskId}/resume`。
- 缴库接收和线边入库成功后，确认解绑调用 `POST /receiving/confirm-vehicle-release`。请求使用独立 UUID，`receivingRequestId` 来自原成功写请求，重试继续使用这两个标识。
- 地标查询调用 `GET /locations/status`，传 `scope=ALL`（全部）或 `scope=STANDARD`（斯坦德潜伏车）。当时的列表按每页 20 条读取，现行看板的楼层和分页规则见上文「2026-12-10 地标区域与四楼入库」。
- 缴库待接收详情使用独立路径 `GET /api/v1/business/nari-warehouse-record-box`。以清单中的 `applicationId` 原文传入 `warehouseRecordId`，从第 1 页开始，每页 100 条，按 `id ASC` 排序。读完全部页后，按 `materialCode` 和 `orderNo` 合计 `quantity`。

## 2026-11-20 接口增量

四楼混扫入库契约为 `2026-11-20.floor4-manual-batch.1`。此前的 `2026-11-20.not-shelving.backend.1` 中，四楼预期接收和不予上架各新增四项操作，当时的验证范围为隔离后端。12 月 10 日契约已将这两组增量标记为生产已部署、待前端验收。原有 45 项 PDA 接口的请求路径与方法均保留。

| 关联功能 | 新版约定与 PDA 接入范围 |
| --- | --- |
| 缴库接收 | `GET /receiving/tasks` 可返回 `NOT_SHELVED`（全部不予上架）和 `PROCESSED`（一部分已接收，其余不予上架）。两者均已结束。申请展示各箱状态、待收数和不可接收原因。旧运输展示后端状态名称和实际接收箱数。 |
| 缴库待接收 | `GET /receiving/pending-tasks` 只分页返回仍有待接收箱的申请。已接收和已不予上架的箱都退出待接收范围，只有实际接收的箱计入 `receivedBoxCount`。 |
| 不予上架 | 单笔使用 `POST /receiving/not-shelving`，跨申请使用 `POST /receiving/not-shelving/batch`，传入申请版本、所选箱明细 ID 和 1～500 字共用原因。成功后按原条件刷新清单。 |
| 四楼线边入库 | 新增预期接收分页、固定明细、人工登记和取消登记。按清单提交入库时，`expectedId` 与 `expectedVersion` 成对提交；原扫码方式可同时省略。PDA 已按新版接入箱车混扫及原子批量提交。 |

接收写 WMS 时，后端按已保存的 SAP 凭证填写 `mes_material_list.lCode`。一笔申请对应多张凭证且无法对应物料时，在写入前拒绝。凭证匹配由后端处理，PDA 的确认请求无需增加字段。契约注明该修正尚未部署到生产。

## 2026-11-19 接收与入库契约

`2026-11-19.application-receiving.production.1` 版明确了缴库申请直接接收的规则。原 45 项 PDA 接口仍可按原路径调用。接收范围及结果以服务端回执和后续查询为准。

- 缴库申请成功条件见本文最新的缴库申请结果核实规则。`wmsPendingCreated=false` 表示接收时生成待上架。
- `GET /receiving/pending-tasks` 按原缴库申请分页，每页20条，后端上限100条。按 `applicationId` 标识记录；`vehicleCode` 可筛原箱码或车码，`locationCode` 筛原对象当前直接位置。摘要无接收资格。
- 扫箱和扫车按本文上方的整单规则处理。历史运输使用 `GET /receiving/tasks` 返回的 `task.eligibility` 及 `task.version`，不沿用清单或容器版本。
- `POST /receiving/confirm` 在按申请接收时使用 `applicationId` 和全部待收明细 ID，历史运输接收使用 `taskId`，两者仅提交一个。独立清理 `POST /receiving/clear-wms-bindings` 仍须提供运输任务 ID。
- 后端确认时按冻结快照生成 WMS 待上架，兼容旧申请已生成的数据。接收与本次箱车关系解除同事务完成。车与位置解绑由员工确认，位置解除后实物占用状态为 `UNKNOWN`。
- 3F 整车发货至 4F 指定线边入库地标仍用 `POST /logistics/tasks`，由后端关联发货箱和冻结物料。`lineSideInboundSources` 是查询诊断信息，创建请求仍使用原对象、版本、目标及适用的发货单号。
- 4F 人工入库和历史记录分别使用“线边入库”“线边入库记录”菜单。新版分开接入批量入库和历史查询。
- 斯坦德 `BY_STATION` 取消成功可直接返回 `CANCELLED`，海康仍以 `ACCEPTED` 后查询终态。现有页面按两种回执走对应流程。取消后的实物结算及解绑资格仍以服务端查询为准。
- 成品发货、缴库申请、手动叫料分别使用 `nari.numbering.shipping-rule`、`nari.numbering.warehouse-application-rule`、`nari.numbering.order-call-rule`。编号由后端生成，旧成功回执保留原编号。

## 接入范围

- 原有18个菜单的45项接口均使用真实请求，已逐菜单完成本地 `nari-logistics.openapi.json` 2026-10-12.1前端适配，18个菜单均已通过用户前端验收（最后菜单手动叫料于2026-10-13确认）。卸车保留完整库位装箱快照、所选关系原ID/版本及实际内容，可选物料展示字段不阻断查询；只有完整关联回执才清空，未知结果手动复用原UUID，不自动重发。料箱绑车/料箱解绑使用Direct摘要（名称必返，无实际内容/批次字段）；绑车校验原有/新增集合及更新版本，解绑核验所有未选关系及箱版本，一键解绑回执须为空。绑定页一键解绑成功使用新料车版本继续扫码，独立解绑页完整成功后清空；未知结果均保留原请求供手动重试。接收确认已补齐object及最新任务版本回执。直接关系接口不复用卸车库位关系；回库继续传 `destinationMode=RETURN_LINE_SIDE`。前端验收完成不代表后端已部署或PDA联调通过。
- 登录、退出、用户详情、部门、热更新参数及文件下载沿用同一 OpenAPI。
- 18 菜单验收记录沿用 2026-10-12.1 基线。最新接收、入库及外部系统联调按新版业务场景复验，未决问题见[后端契约待补充清单](nari-logistics-backend-contract-questions.md)。
- `apiTransport.ts` 始终调用 `uni.request`，不再读取 `VITE_API_MODE`，不提供本地业务数据、延时模拟、模拟错误或失败回退。已有环境文件中的该变量可以删除。
- 旧版库存查询、库房任务（含详情）、容器管理页面及路由、服务、专用组件/类型和测试已移除；扫描录入工具保留。

### 地标查询菜单配置

在 `sys_menu` 的“PDA → 物流作业”下维护“地标查询”，路径为 `/pages/landmark-query/index`，图标为 `map-pin-check`。设置 `terminal_type=MOBILE`、`menu_type=MENU`、`status=1`、`visible=1`。原型顺序位于“运输单管理”和“呼叫空载具”之间；后台分配角色菜单后，首页随 `auth/me` 返回的授权展示该入口。

### 线边入库菜单配置

在 `sys_menu` 的“PDA → 库房作业”下新增以下两条记录，`menu_type=MENU`、`terminal_type=MOBILE`，启用；线边入库设为可见，线边入库记录设为隐藏。可按角色分别授权，首页按后台 `sort_no` 排序。

| 菜单名称 | 页面路径 | 图标 |
| --- | --- | --- |
| 线边入库 | `/pages/line-side-inbound/index` | `warehouse` |
| 线边入库记录 | `/pages/line-side-inbound-records/index` | `clipboard-list` |

现有菜单升级可执行 [PDA 菜单更新脚本](pda-menu-transport.sql)，同时将原取消物流任务菜单更名为运输单管理。脚本保留菜单 ID 和已有授权。

### 线边入库作业

在 `/line-side/inbounds` 下，`GET /locations` 查询或精确识别地标；`POST /scan` 展开料箱或料车；`POST /batch-preview` 在地标确定或更换时预检全部保留箱；`POST /batch` 一次提交 1～100 个不同箱。提交带上地标版本、逐箱版本、发货来源、内容哈希；有预期接收记录时携带成对的预期 ID 和版本。页面不自动授权分拣覆盖。

批量提交的 409 有逐箱失败明细时读取 `data.failures`；通用防重冲突可能没有此数组。超时或回执不完整时保留原请求供员工手动重放。WMS 和分拣异步处理。对接此功能须使用包含四个新接口的后端构建；真机和外部系统联调待验。

### 线边入库记录查询

`GET /line-side/inbounds` 每页 20 条，支持 `boxCode`、`inboundMode`、`syncStatus`、`inboundFrom`、`inboundTo`。未选条件省略。PDA 将本地起止分钟换算为 UTC 时间戳，包含所选截止分钟。

`GET /line-side/inbounds/{id}` 使用分页记录的文本 ID 读取该次入库固定的 `materials`。分拣 `PENDING` 表示本地已经入库、分拣待同步。历史页面只使用上述两个 GET 接口。

## 地址与认证

- 默认固定地址：`http://172.25.2.25:8088`，不再提供环境预设切换。登录页勾选“使用自定义环境地址”后使用设置弹框保存的IPv4地址（可带端口及HTTP/HTTPS协议）；省略协议补HTTP，启用却未有效配置时禁止登录。地址和开关缓存在设备本地，关闭开关不删除地址。
- 在库房作业的两条 MOBILE 菜单记录中维护 `sys_menu.menu_name`。将 `/pages/receiving/index` 配置为“缴库接收”，将 `/pages/pending-receiving/index` 配置为“缴库待接收”。首页直接展示 `auth/me` 返回的 `menuName`。
- 首页每次显示时通过当前会话调用`GET /api/v1/auth/me`获取授权菜单，不使用`/system/menus`全量管理接口。需要返回`menus`数组（无权限返回空数组）及PDA根目录、分类祖先；各层均为`MOBILE`、启用且可见。仅展示已注册的22个本地作业页面中已授权且可见的入口，按`sortNo`排序；加载失败或缺少menus时不回退全部入口。前端仅控制首页展示，服务端继续校验业务权限。
- App 使用登录环境的基础地址，后续请求携带真实登录返回的 Bearer Token。
- H5 默认服务器使用同源 `/api`。`npm run dev:h5` 启动的 Vite 代理转发至默认地址；生产 H5 需由 Web 服务配置 `/api` 反向代理。自定义地址使用绝对URL直连，后端需允许页面来源跨域，HTTPS页面不能直连HTTP混合内容。浏览器预览静态构建产物不会自动获得 Vite 开发代理。
- 登录成功后服务器地址固定在会话中；业务接口、退出登录、WGT参数查询及相对下载接口均使用该地址，修改登录设置不会改写现有会话。
- PDA 需可访问测试后端所在网络；接口不通时只展示真实错误，不使用演示数据补偿。
- 部门来自真实用户详情接口；查询失败或未分配时显示“未分配部门”。不要将历史登录会话里的演示部门当作最新查询结果，联调前重新登录。

## 业务提交及恢复

- 所有写操作由后端判断版本、关系、资格与权限。前端按文档提交请求 UUID 和版本，不在本地生成业务单号、预占或绑定关系。
- 两种绑箱的混料待确认不是写入成功；继续时原样回传服务端凭据及输入并生成新UUID。超时等未知结果仅手动按原UUID重试；409冲突丢弃旧凭据并要求重扫。一键解绑后重新查询箱状态，不根据0条板件关系判断物理空载。BindingLine批次必返，候选批次和名称可缺省。
- 快捷绑箱必须扫描实际代表板件码（33～128字符），提交该panelCode和后端查出的订单、数量；订单只读，不在前端解析码段。同BY_ORDER方式已有绑定可追加，BY_CODE方式须先整箱解绑再切换；代表码不作为数量行的逐件身份。混料继续时不读取已改变的表单值，使用原提交快照。
- 板件解绑查询完整LES关系与逐行批次，实际内容不由列表推断。所选整行提交原字符串关系ID/版本，最多1000条，全部解绑不提交items。完成回执校验UUID、箱码、新版本、关系条数及剩余件数后才清空；未知结果原UUID/内容手动重试，明确拒绝后新UUID，不自动重发。
- 装车只操作SLOT真实库位关系，由装车料箱查询/批量提交校验与DIRECT关系互斥，不自动解绑。容器摘要内容字段可缺省，缺省或UNKNOWN不视为空载。提交仅含配对箱/库位及各自版本和UUID；通用回执匹配请求与完整配对数量才清空，不推算最新容器版本。未知结果同配对手动复用UUID，明确拒绝或编辑配对后生成新UUID。
- 位置绑定按独立解绑资格和全部阻塞任务判断；有阻塞先确认取消，携带任务版本及位置/容器双方版本上下文。取消前保存原请求标识，按账号/环境隔离；ACCEPTED包含内部SENDING，显示处理中，不证明调度已受理，和UNKNOWN均只手动查询原请求、不重发取消。503/404保留原关联，不按FLOW错误文字解锁。最终取消后仍刷新库位、容器、阻塞及实物资格，再次确认解绑；占用对象变化必须清空重扫。完整绑定/解绑回执匹配原UUID及实际1条后才清空，未知操作同UUID/内容手动重试。
- 缴库申请按整车、单箱或多箱提交。关联物料按 `orderNo` 分组，保留箱与物料行的关系。箱内物料详情使用 `WAREHOUSE_APPLICATION` 用途。回执与核实规则见本文“缴库申请结果核实”。
- 接收任务查询仅刷新版本和接收进度，不能证明原 WMS 清理回滚。即使已有新版本或已接收，仍不得更换未决清理请求的 UUID。
- 缴库接收确认与 WMS 历史清理各自保存原请求，按账号和环境隔离。按申请接收的冲突和重试见本文“缴库接收按申请整单确认”。旧送达运输接收的 409、408、5xx、网络或回执异常保留原 UUID、对象、任务版本和备注，页面显示“重试接收”。完整接收回执须匹配原请求范围并带最新版本和新增接收箱数。
- WMS 历史清理使用独立确认及原任务范围。清理返回后按原任务 ID 和对象重查最新版本，查询失败移除旧快照。未决清理始终使用原 UUID 和原任务版本。`affectedCount` 表示完成清理的箱数，远端按箱码及 `status=100` 清理，可能影响同箱其他申请。
- 待接收清单沿用载具/位置精确条件、每页20条和后端排序；任务为运输查询投影，部分接收仍保留，完整范围完成后由后端退出。前端只读显示派生状态与箱数，不按资格自行筛选；文本任务ID、标准任务/容器版本及进度校验不通过时整页保留原数据供手动重试。可选位置不推断，隐藏停止事件与迟到响应，恢复时查第一页，不发接收/清理/物流写请求。
- 成品发货仍使用完整WMS内容及原扫描身份、实际容器/版本。503可能LES已重建；提交前持久化原UUID和完整原请求，清空/新扫码/隐藏不丢失。明确清理失败仅原请求旧version补清理，未知由后端阻止，App不重建、不自动重发。只有完整最终回执才清空并按后端标志询问物流创建。迟到可信结果可结算原本地记录，但不恢复页面或弹窗；账号/环境隔离，存储异常禁止覆盖。人工核查及解锁入口待后端补齐。
- 发货远端清理按箱码，不按状态或申请号隔离；对象卡明示可能影响同箱其他申请，不发送lCode等额外过滤。当前无自动过期不等于永久保存保证，回执保留/缺失/过期处理仍待补；不凭时长、404或新对象查询解锁未决请求。
- 保持现有页面的清空、错误提示、防重复点击及过期响应丢弃规则，不新增原型未确认的占用排队或位置绑定后去向弹窗。
- 取消任务列表校验完整身份/标准任务版本、固定GENERAL、容器/起止及标准运输状态，不根据状态在前端重筛；分页异常保留原页。普通取消只传任务版本与预先保存的UUID，不带解绑上下文；即时只认ACCEPTED/CANCELLED，查询再认FAILED/UNKNOWN，两者均关联原请求及有效处理时间。ACCEPTED统一显示处理中、不保证调度受理，含旧记录恢复；可见时3秒只读轮询，确认框/隐藏停止。未知及查询404保留原UUID，只手动查询，404不证明未发送/过期；FLOW 503当前无记录且无稳定标识，不能按message重新取消。结果原因不设额外长度限制，迟到回执只安全同步原关联及对应任务，不刷新/提示新视图。存储异常保留原记录并禁止新取消，账号/环境改变后旧视图不调用原任务接口。最终取消与实物结算、位置/装载解绑独立。
- 可取消清单当前返回全部未结算是后端待修缺陷，不是新需求；keyword当前匹配任务号/起止位置而非容器/AGV，排序也有偏差。前端不新增资格筛选、不重排、不改已确认搜索条件，交由后端统一筛选、分页及检索实现。
- 呼叫空载具只查目标位置的完整候选，默认响应首项且切换同步载具/版本。候选资格由后端提供，实际内容缺省/UNKNOWN不视为空载；可信当前位置可缺省，若返回须与该起点一致。提交核验原UUID、完整任务/标准版本、载具及非旧聚合版本、真实起止与状态/时间，完整任务UNKNOWN仍代表已创建；成功仅提示并清空。网络/408/5xx/异常回执的手动重试保留原UUID及完整输入，明确拒绝或确认更换起点/目标后新请求；弹窗禁止背景操作、隐藏清空且不自动恢复写入。
- 交通管制仍校验完整区域/版本、历史与分页；锁定/释放回执可能是历史重放，成功后无论有无筛选均重新查询第一页，下一操作必须使用新查询值。刷新失败保留列表并禁止操作，手动重试查询，不重复已成功写入。未知写入仍复用原区域/动作/版本/UUID，不自动重发；二次确认、固定状态按钮及隐藏只读恢复不变，不把控制释放当作车辆离开或任务取消。
- 缴库发起按本页“发起物流任务与缴库发起”流程查询并提交。位置关联料箱时拒绝，固定 GENERAL 及唯一推荐。实际内容与零物料独立，名称、单位和文本批次可选。WAREHOUSE_LOGISTICS 只读详情不改提交版本。完整关联任务、版本、品牌、类型、真实起止及状态时间才清空。未知结果原 UUID 手动重试，明确拒绝或改变车辆、版本、目标后使用新请求。
- 手动叫料候选校验完整三级目标/运行版本、唯一箱/版本/数量及资格原因，起始位置摘要允许缺省层级；不新增订单主数据或生产计划依赖。编辑订单保留原清单，显式查询成功才替换；初次明确拒绝后保留位置/订单、自动刷新一次清单并清除勾选。完整回执关联原UUID/订单/目标/ISO时间及每箱唯一文本任务，支持包括CANCELLED在内六种简化派送状态；完整回执中的UNKNOWN/FAILED/CANCELLED不表示任务未创建，不重新创建或轮询派送。点击“重试原请求”复用原UUID及完整入参提交，不调用独立结果查询、不自动重发。原 `.real.*` 记录兼容旧位置上下文并按账号/环境隔离；无法读取/记录最终结果时保留原记录并禁止新提交，仅提供本地重读。隐藏不显示迟到页面结果，迟到写回仅更新原作用域记录；返回不自动提交、原请求仍运行时禁止并发重试，账号/环境改变后重新进入页面。
- 历史模拟业务记录不迁移到真实业务，旧 `.mock` 存储记录不会读取；不删除真实待确认记录。

## 热更新

- 登录后立即检查，随后按现有一分钟周期查询真实系统参数 `foundation.app.latest-version`、`foundation.app.wgt-file-id`。
- 符合更新条件后由用户确认下载，通过 `/api/v1/files/{id}/download` 获取 WGT；下载、安装仍仅在 App 环境执行。权限、版本及文件 ID 配置见 `wgt-update.md`。
- 不再使用固定空参数抑制更新，测试环境配置的真实新版本可能触发更新提示。

## 自动化验证与联调边界

```sh
# 按需选取本轮功能及受影响共享模块，不默认运行全量
npm test -- src/services/__tests__/externalOperationsUpgrade.test.ts
npm test -- src/services/__tests__/logisticsCancellation.test.ts src/services/__tests__/logisticsCancellationUpgrade.test.ts
npm test -- src/services/__tests__/locationBinding.test.ts src/services/__tests__/locationBindingUpgrade.test.ts src/services/__tests__/shippingUpgrade.test.ts
npm test -- src/services/__tests__/nariContract.test.ts
npm run typecheck
npm run build:h5
npm run build:app
```

- `src/services/__tests__/fixtures/nariBackend.ts` 仅是回归测试的后端替身，由测试在 `uni.request` 注入；没有生产代码引用，不进入应用构建。它的示例编码不代表真实后端存在这些对象。
- 请求契约用例覆盖 57 项 PDA 接口操作、共享明细用途及快速发单的指定目标模式。运行时导出的 Java 校验表达式及可空引用在测试中按业务语义校验。
- 自动化测试不得直接提交真实装箱、卸载、物流、交通管制、SAP/WMS 操作。实际联调应使用专用测试账号、有效业务编码和可恢复数据，由业务人员确认执行范围。
- HTML 交互原型仍用于设计展示，不是实际应用，也不会调用真实接口。
