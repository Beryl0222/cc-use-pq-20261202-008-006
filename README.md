# 展陈言语证据工作台

工作台供文史展览编辑核对展板、馆藏摘录、访客来信和情景脚本中的说话人、年代与主张。默认人物、关系和示例文稿为合成资料。程序适用于本地已整理的文稿，采用确定性的有限语法。它将归属不明或材料冲突交给编辑复核。

## 运行

需要 Node.js 22.16 以上的 22 系列和锁定的开发依赖。

- `npm run build` 编译程序。
- `npm test` 检查文本坐标、引语语境、词法判断、查找、复核和归档。
- `npm run acceptance` 在独立服务进程上完成导入、查找反证和校验证据包。
- `EXHIBIT_DB=./desk.sqlite PORT=8080 npm start` 运行本地工作台。省略数据库时为内存档案。
- `npm run archive -- --help` 查看离线命令。读写 SQLite 的命令共用同一个 `EXHIBIT_DB`。

HTTP 服务仅监听回环地址，面向同一办公机上的受信操作者。证据包的摘要用于比较内容，接收人应另行核对可信的来源摘要。可用 `EXHIBIT_REGISTRY` 指定人物和谓词 JSON。每个档案库固定一份词表，可在另一库试用新版。

## 输入

登记文稿时传入 `id,revision,parent,title,text,kind,lineage,passages,cues`。版本从 1 开始，之后的 parent 为紧邻的上一个版本。相同来源的转载由编辑登记同一 lineage。对照相同人物不表示两条材料是独立来源。

- 段落有 `id,start,end,world,anchor,narrator`，一份文档由不重叠的连续段落覆盖。anchor 为可选的年份区间 `{first,last}`。
- 引语标记包含 `start,end,speaker,world,anchor`，坐标覆盖引号内全部原文。标记者可从登记的人物 ID 或称谓注明说话人。嵌套引语在没有直接归属标记时不借用外层人物。
- 文稿与证据坐标是 JavaScript 的 UTF-16 单元偏移，左闭右开。可查到原字形。表情或扩展汉字的代理对不可拆开；查找中的整片匹配 Unicode 字素规范化后会还原完整字素，不会把连字或合成字符切一半。
- 词表中人物有 `id,label,years,labels`，每个称谓声明适用年份。谓词有 `id,forms`。系统对匹配影子使用 NFKC 和小写，优先最长的合法词形。相同词形若可指多人，先根据年代排除不可能的候选，余下多位时返回候选。

## 解释与查找

支持中文引号、直角引号及尖双引号。段内标记只作用于准确匹配的引语。访客来信与情景脚本内部的套引仍按外层文体查阅。未闭合的引号有诊断。第一人称依赖当前话语中的明确信号，第三人称在同一作用域内找最近一组称谓。句中连接词、古文省略和不在词表的表达可能需要补标。数字年、中文年、到至区间和以可信上下文为基准的相对年支持检索。相对年份在当前话语片段独立累进。世界类型、肯定、否定、假设和疑问分开保留。

展册分开固定各稿版本和复核选择。复核 `accept` 接受当前输出，`suppress` 隐藏此条，`resolve` 只能从已识别的歧义人物中确定一位。复核依据包含原文字句、坐标、语境与词表指纹。旧展册不会被后来的文稿或复核覆盖。同人物、同谓词、相交年份内的历史肯定与否定才纳入反证核对，且双方必须来自不同 lineage。它们是待核对的文稿证据。

检索按中文字及相邻双字、拉丁词和词频排序。可以按人物、谓词、语气、话语类型或年份过滤，也可要求完整短语。默认同一来源只返回排名第一的证据和同组数量。按年可以查看各方实际主张和时间不明的证据。版本对照按同文稿、同段落、同一谓词的原文双字交集配对，用于编辑审读。文字改动过多、调换段落或相似词重复时可能需要人工核对配对。

## 盲审与裁决

盲审提交组合把同一文稿版本交给两到四名初审各自标注触发词、说话人、语气、话语类型和年段。每位初审声明自己看过的原文区间，提交一旦保存即不可更改，同一初审在同一组合中只能提交一次，闭合之前比较结果不可见，因此任何人都不能参照他人意见更新自己的标注。组合闭合时生成比较状态：两人坐标相交的标注配成同一触发（坐标不同但可调和，或一人把两处分句混成一处时单独标出），只有一人标注的位置按另一人的查看范围区分为没有看过与明确判断无该主张，双方都标注但属性不同的记为实质分歧。

第三人（裁决人，不能兼任初审）按比较状态核对原文后裁决分歧，每次裁决只补正一个属性（含存在性），未研究过的其他属性保持未定。裁决引用所依据的比较状态指纹；若裁决期间收到之前缺席的初审，组合生成新的比较状态，旧比较状态与旧裁决全部保留，状态接口会标出旧裁决是否仍然适用，需要裁决人按新状态重新确认。

展册按实际确定到的字段发布：双方一致的属性和已裁决的属性为确定，其余字段保持开放并列入待复核清单。只有人物分歧时，已一致的语气和年段仍可用于不以人物为依据的查找；话语类型（外层讲解还是内层原话）未确定的条目不进入历史反证核对。展册封存时固定当时参与的提交、比较状态和裁决，重放只按这些记录复算；新确定人物后另发新展册，原来只是候选的相反说法即纳入该人的检索。比较报告、对读和复核状态使用同一原文位置与放行依据。

## 接口

- `GET /health`、`GET /registry` 查看服务与词表版本。
- `POST /documents` 保存文稿。 `GET /documents/{id}` 分页列版本，`GET /documents/{id}/{revision}` 查看原文与证据。
- `POST /documents/{id}/{revision}/window` 使用 `start,end` 查看原文窗口。 `GET /documents/{id}/{revision}/audit` 检查段落的引语、时间与人物警告。
- `POST /reviews` 按原文依据登记复核。 `POST /editions` 传入 `id,documents,reviews` 固定展册。
- `POST /bundles` 用 `id,documents,reviews,edition` 原子导入。重复使用同一编号与内容返回相同回执。
- `GET /editions/{id}` 查看展册。 `GET /editions/{id}/replay` 复算并校验。 `GET /editions/{id}/conflicts` 查看独立材料中的反证。
- `POST /editions/{id}/search` 检索。 `POST /editions/{id}/concordance` 按源对读。 `GET /editions/{id}/timeline` 按 `person,verb,from,to` 查询。
- `POST /editions/{id}/triage` 复核待办，可选择 `reason,includeAccepted,limit,cursor`。游标绑定封存展册和筛选条件。
- `POST /editions/{id}/packets` 用 `bases` 选择证据，`POST /verify` 校验其中单个证据包。
- `POST /editions/{id}/compare` 传 `after` 比对另一版。 `POST /editions/{id}/quality` 按固定的文稿版本和确切原文触发坐标比较人工标注，区分漏检、额外结果和属性不一致。
- `POST /blind-sets` 传入 `id,document,revision,roster,adjudicators` 建立盲审组合。 `POST /blind-sets/{id}/submissions` 提交含 `covered,marks` 的初审。 `POST /blind-sets/{id}/close` 闭合组合并生成比较状态。
- `GET /blind-sets/{id}` 查看复核状态与裁决适用性。 `GET /blind-sets/{id}/comparison` 查看比较报告，可用 `?seq=` 取历史比较状态。 `GET /blind-sets/{id}/collation` 按同一原文位置对读。
- `POST /blind-sets/{id}/rulings` 传入 `group,attribute,value,basis` 登记单属性裁决。
- `POST /blind-releases` 传入 `id,sets` 按确定字段封存展册。 `GET /blind-releases/{id}` 查看参与记录与待复核清单。 `GET /blind-releases/{id}/replay` 按当时参与的记录重放校验。 `POST /blind-releases/{id}/search` 按确定字段检索。 `GET /blind-releases/{id}/conflicts` 查看确定证据中的反证。
