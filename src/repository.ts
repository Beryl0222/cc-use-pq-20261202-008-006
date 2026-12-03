import { account,bundle,materialOrder } from './bundle.js';
import { quality,validateReference } from './quality.js';
import { DatabaseSync } from 'node:sqlite';
import { analyse } from './analysis.js';
import { document,edition,key,registry,review } from './input.js';
import { conflicts,digest,formEvidence } from './evidence.js';
import type { Evidence } from './evidence.js';
import type { Analysis,Document,Edition,Registry,Review } from './model.js';
import { compareText,need } from './model.js';
import { concordance,alignment } from './concordance.js';
import { packet,readPacketKeys } from './packets.js';
import { triage } from './triage.js';
import { auditPassages,inspectWindow } from './inspection.js';
import { Search } from './search.js';
import { editorialDelta } from './delta.js';
import { blindSet,blindStatus,blindSubmission,checkSubmissionText,collate,determine,
  reconcile,releaseConflicts,releaseManifest,releaseSearch,ruling } from './blind.js';
import type { BlindSet,BlindSubmission,ComparisonReport,ReleaseEntry,Ruling } from './blind.js';

interface ImportReceipt extends ReturnType<typeof account> {
  id:string;
  edition:string;
  inputDigest:string;
  evidenceDigest:string;
}

const schema=`
CREATE TABLE IF NOT EXISTS registry (
  version INTEGER PRIMARY KEY CHECK(version=1),
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS revisions (
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  lineage TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  analysis_digest TEXT NOT NULL,
  PRIMARY KEY(document,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  FOREIGN KEY(document,revision) REFERENCES revisions(document,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS editions (
  id TEXT PRIMARY KEY,
  manifest TEXT NOT NULL,
  manifest_digest TEXT NOT NULL,
  evidence TEXT NOT NULL,
  evidence_digest TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS blind_sets (
  id TEXT PRIMARY KEY,
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS blind_submissions (
  id TEXT PRIMARY KEY,
  blind_set TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  UNIQUE(blind_set,reviewer)
) STRICT;
CREATE TABLE IF NOT EXISTS blind_comparisons (
  blind_set TEXT NOT NULL,
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(blind_set,seq),
  UNIQUE(blind_set,digest)
) STRICT;
CREATE TABLE IF NOT EXISTS blind_rulings (
  id TEXT PRIMARY KEY,
  blind_set TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS blind_releases (
  id TEXT PRIMARY KEY,
  manifest TEXT NOT NULL,
  manifest_digest TEXT NOT NULL,
  evidence TEXT NOT NULL,
  evidence_digest TEXT NOT NULL
) STRICT;
`;
const limit=10_000;
const engine='voice-index-v1';

interface VersionRow {
  document:string;
  revision:number;
  lineage:string;
  payload:string;
  fingerprint:string;
  analysis_digest:string;
}

interface ReviewRow {
  id:string;
  document:string;
  revision:number;
  payload:string;
  fingerprint:string;
}

interface EditionRow {
  id:string;
  manifest:string;
  manifest_digest:string;
  evidence:string;
  evidence_digest:string;
}

interface BlindSetRow {
  id:string;
  document:string;
  revision:number;
  payload:string;
  fingerprint:string;
}

interface BlindSubmissionRow {
  id:string;
  blind_set:string;
  reviewer:string;
  payload:string;
  fingerprint:string;
}

interface BlindComparisonRow {
  blind_set:string;
  seq:number;
  digest:string;
  payload:string;
}

interface BlindRulingRow {
  id:string;
  blind_set:string;
  payload:string;
  fingerprint:string;
}

interface ReleaseParticipation {
  set:string;
  comparison:string;
  submissions:string[];
  rulings:string[];
}

interface EnrichedRelease {
  id:string;
  sets:ReleaseParticipation[];
}

interface Compared {
  manifest:Edition;
  evidence:Evidence[];
  inputDigest:string;
  evidenceDigest:string;
}

function stored<T>(raw:string, expected:string, name:string):T {
  const result=JSON.parse(raw) as T;
  need(digest(result)===expected,'integrity-error',name+' 指纹不一致',500);
  return result;
}

export class Repository {
  private db:DatabaseSync;
  private writing=false;
  readonly registry:Registry;
  readonly registryDigest:string;

  constructor(path:string,raw:unknown) {
    this.registry=registry(raw);
    this.registryDigest=digest(this.registry);
    this.db=new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
      this.transact(()=>{
        const version=this.db.prepare('PRAGMA user_version').get()?.user_version;
        need(version===0||version===1,'schema-mismatch','不支持此档案库结构',500);
        this.db.exec(schema);
        const row=this.db.prepare('SELECT payload,fingerprint FROM registry WHERE version=1').get();
        if(row) {
          stored(String(row.payload),String(row.fingerprint),'人物与谓词表');
          need(row.fingerprint===this.registryDigest,'registry-mismatch','档案库已绑定另一份人物和谓词表',409);
        } else this.db.prepare('INSERT INTO registry VALUES(1,?,?)').run(JSON.stringify(this.registry),this.registryDigest);
        this.db.exec('PRAGMA user_version=1');
      });
    } catch(error) {
      this.db.close();
      throw error;
    }
  }

  private transact<T>(work:()=>T):T {
    if(this.writing) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.writing=true;
    try {
      const value=work();
      this.db.exec('COMMIT');
      return value;
    } catch(error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.writing=false;
    }
  }

  private version(id:string,revision:number) {
    const row=this.db.prepare('SELECT * FROM revisions WHERE document=? AND revision=?').get(id,revision);
    return row as unknown as VersionRow|undefined;
  }

  private decodeVersion(row:VersionRow) {
    const doc=stored<Document>(row.payload,row.fingerprint,'原文版本');
    need(doc.id===row.document&&doc.revision===row.revision&&doc.lineage===row.lineage,
      'integrity-error','原文档案编号不一致',500);
    return doc;
  }

  private material(id:string,revision:number) {
    const row=this.version(id,revision);
    need(row,'missing-document','没有这个文稿版本',404);
    const doc=this.decodeVersion(row);
    const result=analyse(doc,this.registry);
    need(row.analysis_digest===digest({engine,result}),'integrity-error','当前解析结果与封存指纹不同',500);
    return {doc,result,fingerprint:row.fingerprint,analysisDigest:row.analysis_digest};
  }

  putDocument(raw:unknown) {
    const doc=document(raw,this.registry);
    const fingerprint=digest(doc);
    const result=analyse(doc,this.registry);
    const analysisDigest=digest({engine,result});
    return this.transact(()=>{
      const current=this.version(doc.id,doc.revision);
      if(current) {
        this.decodeVersion(current);
        need(current.fingerprint===fingerprint,'material-conflict','相同文稿版本已有不同内容',409);
        need(current.analysis_digest===analysisDigest,'integrity-error','已保存解析指纹不同',500);
        return {id:doc.id,revision:doc.revision,fingerprint,analysisDigest,created:false};
      }
      if(doc.parent!==null) {
        const earlier=this.version(doc.id,doc.parent);
        need(earlier,'missing-parent','先保存紧邻的上一版原文',409);
        this.decodeVersion(earlier);
        need(earlier.lineage===doc.lineage,'lineage-conflict','原文版本不能自行更改来源组',409);
      }
      this.db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?)')
        .run(doc.id,doc.revision,doc.lineage,JSON.stringify(doc),fingerprint,analysisDigest);
      return {id:doc.id,revision:doc.revision,fingerprint,analysisDigest,created:true};
    });
  }

  document(id:string,revision:number) {
    const material=this.material(id,revision);
    return {document:material.doc,analysis:material.result,
      fingerprint:material.fingerprint,analysisDigest:material.analysisDigest,
      evidence:formEvidence(material.doc,material.result,this.registryDigest)};
  }

  window(id:string,revision:number,input:unknown) {
    const {doc,result}=this.material(id,revision);
    return inspectWindow(doc,result,input);
  }

  audit(id:string,revision:number) {
    const data=this.material(id,revision);
    return {id,revision,digest:data.analysisDigest,items:auditPassages(data.doc,data.result)};
  }

  private reviewRow(id:string):ReviewRow|undefined {
    return this.db.prepare('SELECT * FROM reviews WHERE id=?').get(id) as unknown as ReviewRow|undefined;
  }

  private loadReview(id:string) {
    const row=this.reviewRow(id);
    need(row,'missing-review','缺少复核 '+id,404);
    const item=stored<Review>(row.payload,row.fingerprint,'复核意见');
    need(item.id===row.id&&item.document===row.document&&item.revision===row.revision,
      'integrity-error','复核档案编号不一致',500);
    return item;
  }

  putReview(raw:unknown) {
    const input=review(raw);
    const fingerprint=digest(input);
    return this.transact(()=>{
      const material=this.material(input.document,input.revision);
      formEvidence(material.doc,material.result,this.registryDigest,[input]);
      const previous=this.reviewRow(input.id);
      if(previous) {
        this.loadReview(input.id);
        need(previous.fingerprint===fingerprint,'review-id-conflict','相同复核编号已有不同意见',409);
        return {review:input,created:false,fingerprint};
      }
      this.db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?)')
        .run(input.id,input.document,input.revision,JSON.stringify(input),fingerprint);
      return {review:input,created:true,fingerprint};
    });
  }

  private build(manifest:Edition) {
    const reviews=new Map<string,Review[]>();
    for(const id of manifest.reviews) {
      const item=this.loadReview(id);
      const selection=manifest.documents.find(doc=>doc.id===item.document&&doc.revision===item.revision);
      need(selection,'review-scope','复核 '+id+' 与展册选定版本不一致',409);
      const list=reviews.get(item.document)??[];
      list.push(item);
      reviews.set(item.document,list);
    }
    const entries:Evidence[]=[];
    const material=[];
    for(const selected of manifest.documents) {
      const {doc,result,fingerprint,analysisDigest}=this.material(selected.id,selected.revision);
      entries.push(...formEvidence(doc,result,this.registryDigest,reviews.get(doc.id)));
      material.push({...selected,fingerprint,analysisDigest});
      need(entries.length<=limit,'edition-capacity','此展册断言数量超出本地上限',413);
    }
    const inputDigest=digest({manifest,registry:this.registryDigest,material});
    return {inputDigest,evidence:entries,evidenceDigest:digest(entries)};
  }

  private editionRow(id:string):EditionRow|undefined {
    return this.db.prepare('SELECT * FROM editions WHERE id=?').get(id) as unknown as EditionRow|undefined;
  }

  putEdition(raw:unknown) {
    const manifest=edition(raw);
    return this.transact(()=>{
      const data=this.build(manifest);
      const old=this.editionRow(manifest.id);
      if(old) {
        const original=this.load(manifest.id);
        need(original.inputDigest===data.inputDigest,'edition-conflict','此展册编号已封存不同材料',409);
        return {id:manifest.id,created:false,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
      }
      this.db.prepare('INSERT INTO editions VALUES(?,?,?,?,?)').run(manifest.id,JSON.stringify(manifest),
        data.inputDigest,JSON.stringify(data.evidence),data.evidenceDigest);
      return {id:manifest.id,created:true,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
    });
  }

  private load(name:string):Compared {
    const row=this.editionRow(name);
    need(row,'missing-edition','找不到该展册',404);
    const manifest=JSON.parse(row.manifest) as Edition;
    need(manifest.id===row.id,'integrity-error','展册编号不一致',500);
    const entries=stored<Evidence[]>(row.evidence,row.evidence_digest,'展册证据');
    return {manifest,evidence:entries,inputDigest:row.manifest_digest,evidenceDigest:row.evidence_digest};
  }

  edition(name:string) {
    const item=this.load(name);
    return {manifest:item.manifest,inputDigest:item.inputDigest,evidenceDigest:item.evidenceDigest,
      statements:item.evidence.length,registry:this.registryDigest};
  }

  replay(name:string) {
    const item=this.load(name);
    const actual=this.build(item.manifest);
    need(actual.inputDigest===item.inputDigest&&actual.evidenceDigest===item.evidenceDigest,
      'integrity-error','重放得到的证据与封存结果不同',500);
    return {...this.edition(name),verified:true};
  }

  import(raw:unknown) {
    const work=bundle(raw);
    const order=materialOrder(work.documents).map(raw=>document(raw,this.registry));
    const reviews=work.reviews.map(review).sort((a,b)=>a.id.localeCompare(b.id,'en'));
    need(new Set(reviews.map(item=>item.id)).size===reviews.length,'duplicate-review','同一次导入中复核编号重复');
    const manifest=edition(work.edition);
    const source=digest({engine,order,reviews,manifest});
    return this.transact(()=>{
      const previous=this.db.prepare('SELECT * FROM imports WHERE id=?').get(work.id);
      if(previous) {
        need(previous.source===source,'import-conflict','批量导入编号已用于不同材料',409);
        const result=stored<ImportReceipt>(String(previous.payload),String(previous.fingerprint),'导入回执');
        need(result.id===work.id&&result.edition===manifest.id,'integrity-error','导入回执编号不一致',500);
        this.replay(manifest.id);
        return {...result,created:false};
      }
      const included=order.map(raw=>this.putDocument(raw));
      for(const review of reviews) this.putReview(review);
      const editionResult=this.putEdition(manifest);
      const data=this.load(manifest.id);
      const result={id:work.id,edition:editionResult.id,
        inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest,
        ...account(manifest,data.evidence,included)};
      this.db.prepare('INSERT INTO imports VALUES(?,?,?,?)')
        .run(work.id,source,JSON.stringify(result),digest(result));
      return {...result,created:true};
    });
  }

  triage(name:string,input:unknown) {
    const item=this.load(name);
    return {edition:name,evidenceDigest:item.evidenceDigest,
      ...triage(item.evidence,input,digest({name,digest:item.evidenceDigest}))};
  }

  quality(name:string,input:unknown) {
    const item=this.load(name);
    const local=new Map<string,string>();
    for(const row of item.manifest.documents) {
      const material=this.material(row.id,row.revision);
      local.set(row.id+'/'+row.revision,material.doc.text);
    }
    const reference=validateReference(input,this.registry,local);
    return {edition:name,evidenceDigest:item.evidenceDigest,
      ...quality(item.evidence,reference)};
  }

  query(name:string,input:unknown) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...new Search(data.evidence).run(input)};
  }

  concordance(name:string,input:unknown) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...concordance(data.evidence,input)};
  }

  timeline(name:string,person:string,verb:string,from:number,to:number) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...alignment(data.evidence,person,verb,from,to)};
  }

  packets(name:string,input:unknown) {
    const data=this.load(name);
    const bases=readPacketKeys(input);
    const index=new Map(data.evidence.map(item=>[item.basis,item]));
    const cached=new Map<string,ReturnType<Repository['material']>>();
    const packets=[];
    for(const basis of bases) {
      const item=index.get(basis);
      need(item&&item.resolution!=='suppressed','missing-evidence','封存展册没有这项可发布证据',404);
      const key=item.document+'/'+item.revision;
      let source=cached.get(key);
      if(!source) {
        source=this.material(item.document,item.revision);
        cached.set(key,source);
      }
      packets.push(packet(source.doc,source.result,item,name,data.evidenceDigest));
    }
    return {edition:name,evidenceDigest:data.evidenceDigest,packets};
  }

  contradictions(name:string) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,items:conflicts(data.evidence)};
  }

  compare(before:string,after:string) {
    const a=this.load(before),b=this.load(after);
    return {before,after,oldDigest:a.evidenceDigest,newDigest:b.evidenceDigest,
      ...editorialDelta(a.evidence,b.evidence)};
  }

  history(document:unknown,after:number,limit:number) {
    const id=key(document,'document');
    const rows=this.db.prepare('SELECT * FROM revisions WHERE document=? AND revision>? ORDER BY revision LIMIT ?')
      .all(id,after,limit+1) as unknown as VersionRow[];
    const page=rows.slice(0,limit);
    return {items:page.map(row=>{
      const doc=this.decodeVersion(row);
      return {id:doc.id,title:doc.title,revision:doc.revision,parent:doc.parent,
        lineage:doc.lineage,digest:row.fingerprint,analysis:row.analysis_digest};
    }),next:rows.length>limit?page.at(-1)!.revision:null};
  }

  private blindSetRow(id:string):BlindSetRow|undefined {
    return this.db.prepare('SELECT * FROM blind_sets WHERE id=?').get(id) as unknown as BlindSetRow|undefined;
  }

  private loadBlindSet(id:string):BlindSet {
    const row=this.blindSetRow(id);
    need(row,'missing-set','没有这个盲审提交组合',404);
    const item=stored<BlindSet>(row.payload,row.fingerprint,'盲审组合');
    need(item.id===row.id&&item.document===row.document&&item.revision===row.revision,
      'integrity-error','盲审组合档案编号不一致',500);
    return item;
  }

  putBlindSet(raw:unknown) {
    const set=blindSet(raw);
    const fingerprint=digest(set);
    return this.transact(()=>{
      this.material(set.document,set.revision);
      const previous=this.blindSetRow(set.id);
      if(previous) {
        this.loadBlindSet(set.id);
        need(previous.fingerprint===fingerprint,'set-conflict','相同组合编号已有不同定义',409);
        return {id:set.id,created:false,fingerprint};
      }
      this.db.prepare('INSERT INTO blind_sets VALUES(?,?,?,?,?)')
        .run(set.id,set.document,set.revision,JSON.stringify(set),fingerprint);
      return {id:set.id,created:true,fingerprint};
    });
  }

  private submissionRow(id:string):BlindSubmissionRow|undefined {
    return this.db.prepare('SELECT * FROM blind_submissions WHERE id=?').get(id) as
      unknown as BlindSubmissionRow|undefined;
  }

  private loadSubmission(id:string):BlindSubmission {
    const row=this.submissionRow(id);
    need(row,'missing-submission','缺少初审提交 '+id,404);
    const item=stored<BlindSubmission>(row.payload,row.fingerprint,'初审提交');
    need(item.id===row.id&&item.set===row.blind_set&&item.reviewer===row.reviewer,
      'integrity-error','初审提交档案编号不一致',500);
    return item;
  }

  private submissionsFor(set:string) {
    const rows=this.db.prepare('SELECT * FROM blind_submissions WHERE blind_set=? ORDER BY reviewer')
      .all(set) as unknown as BlindSubmissionRow[];
    return rows.map(row=>this.loadSubmission(row.id));
  }

  private latestComparison(set:string) {
    return this.db.prepare('SELECT seq,digest FROM blind_comparisons WHERE blind_set=? ORDER BY seq DESC LIMIT 1')
      .get(set) as unknown as {seq:number;digest:string}|undefined;
  }

  private loadComparison(set:string,value:string):ComparisonReport {
    const row=this.db.prepare('SELECT * FROM blind_comparisons WHERE blind_set=? AND digest=?')
      .get(set,value) as unknown as BlindComparisonRow|undefined;
    need(row,'unknown-basis','没有这份裁决前件',404);
    const report=stored<ComparisonReport>(row.payload,row.digest,'比较状态');
    need(report.set===row.blind_set&&report.seq===row.seq,'integrity-error','比较状态档案编号不一致',500);
    return report;
  }

  private snapshot(set:BlindSet,doc:Document) {
    const submissions=this.submissionsFor(set.id);
    const latest=this.latestComparison(set.id);
    const seq=(latest?.seq??0)+1;
    const body=reconcile(doc,set,submissions,seq,this.registryDigest);
    const value=digest(body);
    this.db.prepare('INSERT INTO blind_comparisons VALUES(?,?,?,?)')
      .run(set.id,seq,value,JSON.stringify(body));
    return {seq,digest:value};
  }

  putBlindSubmission(raw:unknown) {
    const input=blindSubmission(raw,this.registry);
    const fingerprint=digest(input);
    return this.transact(()=>{
      const set=this.loadBlindSet(input.set);
      const material=this.material(set.document,set.revision);
      checkSubmissionText(input,material.doc.text);
      need(set.roster.includes(input.reviewer),'unknown-reviewer','提交人不在初审名单',409);
      const previous=this.submissionRow(input.id);
      if(previous) {
        this.loadSubmission(input.id);
        need(previous.fingerprint===fingerprint,'submission-conflict','相同提交编号已有不同内容',409);
        return {id:input.id,created:false,fingerprint,seq:null,digest:null};
      }
      need(!this.db.prepare('SELECT 1 FROM blind_submissions WHERE blind_set=? AND reviewer=?')
        .get(input.set,input.reviewer),
        'reviewer-already-submitted','该初审已经提交，闭合前不能参照他人意见更新',409);
      this.db.prepare('INSERT INTO blind_submissions VALUES(?,?,?,?,?)')
        .run(input.id,input.set,input.reviewer,JSON.stringify(input),fingerprint);
      const snapshot=this.latestComparison(input.set)?this.snapshot(set,material.doc):null;
      return {id:input.id,created:true,fingerprint,seq:snapshot?.seq??null,digest:snapshot?.digest??null};
    });
  }

  closeBlindSet(id:string) {
    const name=key(id,'blind set');
    return this.transact(()=>{
      const set=this.loadBlindSet(name);
      const latest=this.latestComparison(name);
      if(latest) return {id:name,created:false,seq:latest.seq,digest:latest.digest};
      const submissions=this.submissionsFor(name);
      need(submissions.length>0,'empty-set','没有初审提交，不能闭合',409);
      const material=this.material(set.document,set.revision);
      const snapshot=this.snapshot(set,material.doc);
      return {id:name,created:true,seq:snapshot.seq,digest:snapshot.digest};
    });
  }

  blindSetStatus(id:string) {
    const name=key(id,'blind set');
    const set=this.loadBlindSet(name);
    const latest=this.latestComparison(name)??null;
    const comparison=latest?this.loadComparison(name,latest.digest):null;
    return blindStatus(set,this.submissionsFor(name),latest,comparison,this.rulingsFor(name));
  }

  blindComparison(id:string,seq?:number) {
    const name=key(id,'blind set');
    this.loadBlindSet(name);
    const row=seq===undefined?this.latestComparison(name):
      this.db.prepare('SELECT seq,digest FROM blind_comparisons WHERE blind_set=? AND seq=?')
        .get(name,seq) as unknown as {seq:number;digest:string}|undefined;
    need(row,'missing-comparison','没有该比较状态',404);
    return {...this.loadComparison(name,row.digest),digest:row.digest};
  }

  blindCollation(id:string) {
    const name=key(id,'blind set');
    this.loadBlindSet(name);
    const latest=this.latestComparison(name);
    need(latest,'set-not-closed','提交组合尚未闭合',409);
    const comparison=this.loadComparison(name,latest.digest);
    const rulings=this.rulingsFor(name).filter(item=>item.basis===latest.digest);
    return {...collate(comparison,determine(comparison,rulings)),digest:latest.digest};
  }

  private rulingRow(id:string):BlindRulingRow|undefined {
    return this.db.prepare('SELECT * FROM blind_rulings WHERE id=?').get(id) as
      unknown as BlindRulingRow|undefined;
  }

  private loadRuling(id:string):Ruling {
    const row=this.rulingRow(id);
    need(row,'missing-ruling','缺少裁决 '+id,404);
    const item=stored<Ruling>(row.payload,row.fingerprint,'裁决');
    need(item.id===row.id&&item.set===row.blind_set,'integrity-error','裁决档案编号不一致',500);
    return item;
  }

  private rulingsFor(set:string) {
    const rows=this.db.prepare('SELECT * FROM blind_rulings WHERE blind_set=? ORDER BY id')
      .all(set) as unknown as BlindRulingRow[];
    return rows.map(row=>this.loadRuling(row.id));
  }

  putBlindRuling(raw:unknown) {
    const input=ruling(raw);
    const fingerprint=digest(input);
    return this.transact(()=>{
      const set=this.loadBlindSet(input.set);
      need(set.adjudicators.includes(input.adjudicator),'unknown-adjudicator','裁决人不在裁决名单',409);
      if(input.attribute==='person'&&input.value!==null)
        need(this.registry.people.some(person=>person.id===input.value),'unknown-person','裁决的人物未登记');
      if(input.attribute==='verb')
        need(this.registry.predicates.some(row=>row.id===input.value),'unknown-predicate','裁决的谓词未登记');
      const latest=this.latestComparison(input.set);
      need(latest,'set-not-closed','提交组合尚未闭合，不能裁决',409);
      const comparison=this.loadComparison(input.set,input.basis);
      const group=comparison.groups.find(item=>item.span.start===input.group.start&&
        item.span.end===input.group.end);
      need(group,'unknown-group','裁决引用的原文位置不在比较结果中',409);
      if(input.attribute==='presence')
        need(group.presenceStatus!=='agreed-present','attribute-not-open','该位置的存在性并无分歧',409);
      else
        need(group.attributes[input.attribute].status!=='agreed',
          'attribute-not-open','该属性在初审中已一致，无需裁决',409);
      const previous=this.rulingRow(input.id);
      if(previous) {
        this.loadRuling(input.id);
        need(previous.fingerprint===fingerprint,'ruling-id-conflict','相同裁决编号已有不同内容',409);
        return {id:input.id,created:false,fingerprint,current:input.basis===latest.digest};
      }
      const clash=this.rulingsFor(input.set).some(item=>item.basis===input.basis&&
        item.group.start===input.group.start&&item.group.end===input.group.end&&
        item.attribute===input.attribute);
      need(!clash,'ruling-conflict','该位置属性在此比较状态下已有裁决',409);
      this.db.prepare('INSERT INTO blind_rulings VALUES(?,?,?,?)')
        .run(input.id,input.set,JSON.stringify(input),fingerprint);
      return {id:input.id,created:true,fingerprint,current:input.basis===latest.digest};
    });
  }

  private releaseRow(id:string):EditionRow|undefined {
    return this.db.prepare('SELECT * FROM blind_releases WHERE id=?').get(id) as
      unknown as EditionRow|undefined;
  }

  private buildRelease(manifest:ReturnType<typeof releaseManifest>) {
    const participation:ReleaseParticipation[]=[];
    const entries:ReleaseEntry[]=[];
    for(const setId of manifest.sets) {
      const set=this.loadBlindSet(setId);
      const latest=this.latestComparison(setId);
      need(latest,'set-not-closed','提交组合尚未闭合，不能发布',409);
      const comparison=this.loadComparison(setId,latest.digest);
      const rulings=this.rulingsFor(setId).filter(item=>item.basis===latest.digest);
      entries.push(...determine(comparison,rulings));
      participation.push({set:setId,comparison:latest.digest,
        submissions:this.submissionsFor(setId).map(item=>item.id),
        rulings:rulings.map(item=>item.id).sort(compareText)});
      need(entries.length<=limit,'release-capacity','此展册断言数量超出本地上限',413);
    }
    entries.sort((a,b)=>compareText(a.document,b.document)||a.revision-b.revision||
      a.span.start-b.span.start||a.span.end-b.span.end||compareText(a.set,b.set));
    const enriched:EnrichedRelease={id:manifest.id,sets:participation};
    const inputDigest=digest({manifest:enriched,registry:this.registryDigest});
    return {enriched,inputDigest,evidence:entries,evidenceDigest:digest(entries)};
  }

  putBlindRelease(raw:unknown) {
    const manifest=releaseManifest(raw);
    return this.transact(()=>{
      const data=this.buildRelease(manifest);
      const previous=this.releaseRow(manifest.id);
      if(previous) {
        const original=this.loadRelease(manifest.id);
        need(original.inputDigest===data.inputDigest,'release-conflict','此展册编号已封存不同材料',409);
        return {id:manifest.id,created:false,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
      }
      this.db.prepare('INSERT INTO blind_releases VALUES(?,?,?,?,?)').run(manifest.id,
        JSON.stringify(data.enriched),data.inputDigest,JSON.stringify(data.evidence),data.evidenceDigest);
      return {id:manifest.id,created:true,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
    });
  }

  private loadRelease(name:string) {
    const row=this.releaseRow(name);
    need(row,'missing-release','找不到该展册',404);
    const manifest=JSON.parse(row.manifest) as EnrichedRelease;
    need(manifest.id===row.id,'integrity-error','展册编号不一致',500);
    const entries=stored<ReleaseEntry[]>(row.evidence,row.evidence_digest,'展册证据');
    return {manifest,evidence:entries,inputDigest:row.manifest_digest,evidenceDigest:row.evidence_digest};
  }

  blindRelease(name:string) {
    const item=this.loadRelease(key(name,'blind release'));
    return {id:item.manifest.id,manifest:item.manifest,inputDigest:item.inputDigest,
      evidenceDigest:item.evidenceDigest,statements:item.evidence.length,
      pending:item.evidence.filter(entry=>entry.open.length).map(entry=>({set:entry.set,
        document:entry.document,revision:entry.revision,span:entry.span,basis:entry.basis,open:entry.open}))};
  }

  replayBlindRelease(name:string) {
    const item=this.loadRelease(key(name,'blind release'));
    const entries:ReleaseEntry[]=[];
    for(const part of item.manifest.sets) {
      const comparison=this.loadComparison(part.set,part.comparison);
      const present=comparison.roster.flatMap(row=>row.submission?[row.submission]:[]).sort(compareText);
      need(JSON.stringify(present)===JSON.stringify([...part.submissions].sort(compareText)),
        'integrity-error','封存参与记录与比较状态不一致',500);
      const rulings=part.rulings.map(id=>this.loadRuling(id));
      for(const item2 of rulings)
        need(item2.set===part.set&&item2.basis===part.comparison,
          'integrity-error','封存裁决与参与记录不一致',500);
      entries.push(...determine(comparison,rulings));
    }
    entries.sort((a,b)=>compareText(a.document,b.document)||a.revision-b.revision||
      a.span.start-b.span.start||a.span.end-b.span.end||compareText(a.set,b.set));
    const inputDigest=digest({manifest:item.manifest,registry:this.registryDigest});
    need(inputDigest===item.inputDigest&&digest(entries)===item.evidenceDigest,
      'integrity-error','重放得到的证据与封存结果不同',500);
    return {...this.blindRelease(name),verified:true};
  }

  blindReleaseSearch(name:string,input:unknown) {
    const item=this.loadRelease(key(name,'blind release'));
    return {release:item.manifest.id,evidenceDigest:item.evidenceDigest,
      ...releaseSearch(item.evidence,input)};
  }

  blindReleaseConflicts(name:string) {
    const item=this.loadRelease(key(name,'blind release'));
    return {release:item.manifest.id,evidenceDigest:item.evidenceDigest,
      items:releaseConflicts(item.evidence)};
  }

  close() {
    this.db.close();
  }
}
