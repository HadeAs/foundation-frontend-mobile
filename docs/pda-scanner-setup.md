# 南瑞物流管理系统 · Zebra PDA 扫码配置指南

适用于安装了南瑞物流 Android APK、使用 Zebra DataWedge 和机身扫描键的 PDA。每台设备配置一次，各扫码作业页共用。不同版本的中文菜单名称可能略有差异，可对照下方英文名称。

**配置目标**　打开作业页，直接按机身扫描键即可读码，无需点输入框或按回车。页面上的“扫码”按钮调用摄像头，检查扫描头时请使用机身按键。

## 1. 新建配置并关联南瑞物流

1. 先在 PDA 上安装并打开一次正式 APK，确认登录页显示“南瑞物流管理系统”。
2. 打开 **DataWedge → 右上角 ⋮ → 设置**，勾选“启用 DataWedge”，返回配置文件列表。
3. 已有 `IndustrialMobile` 就点开它。首次配置时点 **⋮ → 新建配置文件（New profile）**，输入 `IndustrialMobile` 并确定。勾选“启用配置文件（Profile enabled）”。
4. 进入 **关联的应用程序（Associated apps）**。如果看到“当前无应用程序与此配置文件关联”，在这个页面点 **右上角 ⋮ → 新建应用程序/活动（New app/activity）**。
5. 选择 **南瑞物流**（Android 包名 `com.dfp.foundation.mobile`），在活动列表中选择 **`*`（所有活动）**。返回关联页，核对包名和 `*`，再返回配置详情。

上述包名适用于正式 APK。使用 HBuilderX 调试基座时，按基座实际包名关联。

## 2. 配置扫描头和广播输出

在 **DataWedge → IndustrialMobile** 内逐项核对。表中的代码区分大小写，填写时保留英文句点，去掉首尾空格。

| 设置项 | 应填值或操作 |
| --- | --- |
| 条码输入（Barcode input） | **开启** |
| 扫描器选择（Scanner selection） | 使用内置扫描头（Internal Imager）。只有内置扫描头时也可选自动（Auto） |
| 硬件触发（Hardware trigger） | **开启**，如设备提供此选项 |
| 按键输出（Keystroke output） | **关闭**，避免同一条码又被当作键盘输入 |
| Intent 输出（Intent output） | **开启** |
| Intent 操作（Intent action） | `com.dcloud.uniapp.scan` |
| Intent 类别（Intent category） | `android.intent.category.DEFAULT` |
| Intent 传递方式（Intent delivery） | **广播 Intent（Broadcast Intent）** |
| 组件信息（Component Information） | 若有此选项，建议将接收应用包名设为 `com.dfp.foundation.mobile` |
| 数据格式（Data formatting） | 发送条码原文，前后缀留空，关闭追加 Enter、Tab 和十六进制转换 |

**条码类型**　进入“条码输入 → 配置扫描器设置 → 解码器（Decoders）”，按现场标签启用相应码制，例如 Code 128、QR Code 或 Data Matrix。若只有某类标签读不出，优先核对该码制和长度限制。

**广播接收方**　已启用签名校验时，需匹配当前安装包的签名。DataWedge 自动把条码文本放入 `com.symbol.datawedge.data_string`，该字段无需手填。

逐级返回 DataWedge 配置文件列表，重新打开南瑞物流的扫码作业页。

## 3. 现场验证

使用有“板件解绑”权限的账号，准备一个允许解绑、已按板件唯一码绑定的料箱及其中一件板件。**验证只需查询和勾选，结束时点“清空页面”。**

| 操作 | 应看到的结果 |
| --- | --- |
| 打开“常规作业 → 板件解绑”，保持输入框无光标，按机身扫描键扫箱码 | 显示“箱子信息”和已绑定物料，箱号与标签一致 |
| 等箱内明细加载完，按一次扫描键扫箱内板件唯一码 | 对应记录勾选一次，已选数量变为 1，无重复扫码提示 |
| 息屏后亮屏解锁，回到同一页面 | 箱号和已选记录仍在。若有第二个板件，可继续扫码勾选 |
| 点“清空页面”，退出后重新进入，再扫箱码 | 可再次读到该箱，验证完成后点“清空页面” |

扫码后输入框可能立即清空，以页面显示的箱号、明细和勾选结果判断。若出现业务提示，可手动输入同一编码并按回车，对比两次结果。

## 4. 常见问题

| 现场现象 | 处理方法 |
| --- | --- |
| 关联列表为空或找不到南瑞物流 | 按第 1 节第 4～5 步添加应用。若目标应用已关联其他配置，先核实旧关联，再将该应用移至 `IndustrialMobile`。检查 DataWedge 设置中的“禁用应用列表” |
| 按机身扫描键没有扫描光束 | 依次检查 DataWedge 总开关、配置文件、条码输入、扫描器选择及硬件触发 |
| 有解码提示，作业页无反应 | 核对当前 APK 的关联、Intent 操作、类别、广播传递方式和组件包名。关闭弹窗，等页面可扫码后再试 |
| 需要先点输入框，或扫一次出现两次结果 | 确认当前生效的配置已关闭按键输出、开启 Intent 输出，并检查是否有其他扫码工具同时发送条码 |
| 扫码后跳转页面、自动换行或编码多出字符 | 检查传递方式是否为“广播 Intent”，清除额外的前后缀、回车、Tab 和自定义格式化规则 |
| 手输和扫码均提示编码不存在或状态不允许 | 核对当前作业要求的编码类型、登录环境和后台业务数据 |
| 更新后失效 | WGT 更新通常只需复测。重装正式 APK 后，确认关联应用和已配置的组件包名均为 `com.dfp.foundation.mobile`。换签名时重新核对签名校验。更换 PDA 后在新设备上重新配置 |

## 5. 维护人员说明

- 本指南采用前台应用关联方式。南瑞物流进入扫码页时还会请求切换到 `IndustrialMobile`。Zebra 的 `SWITCH_TO_PROFILE` 用于未关联应用的配置文件，按本指南完成关联后，由 DataWedge 在应用进入前台时自动启用配置。可在 [Zebra 配置文件管理](https://techdocs.zebra.com/datawedge/latest/guide/createprofile/) 和 [配置切换说明](https://techdocs.zebra.com/datawedge/latest/guide/api/switchtoprofile/) 中核对。
- 现有设备若使用 `com.symbol.datawedge.DWDEMO` 或 `android.intent.ACTION_DECODE_DATA` 且扫码正常，可继续沿用。新设备统一采用第 2 节的单个动作。`com.symbol.datawedge.api.ACTION` 用于向 DataWedge 发送控制命令，请勿填入条码输出的 Intent 操作栏。
- 若设备只支持键盘输出，关闭 Intent 输出，开启按键输出，发送条码原文并在末尾追加一次 Enter。建议先点作业页的扫码输入框，避免条码误填到订单号或数量等输入框。

设备设置参考 [Zebra 条码输入](https://techdocs.zebra.com/datawedge/latest/guide/input/barcode/)、[Intent 输出](https://techdocs.zebra.com/datawedge/latest/guide/output/intent/) 和 [基本数据格式](https://techdocs.zebra.com/datawedge/latest/guide/process/bdf/)。项目实现见 [广播监听](../src/composables/usePdaScanner.ts)、[条码解析](../src/services/scanAdapter.ts) 和 [键盘输入](../src/composables/useKeyboardScanner.ts)。
