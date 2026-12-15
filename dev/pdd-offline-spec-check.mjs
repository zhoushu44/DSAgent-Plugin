// 离线核验并生成修正候选；不访问平台、不修改技能文件。
import fs from 'node:fs';
const f='artifacts/pdd-publish-http/native-draft-edit-captured.json';
const b=JSON.parse(fs.readFileSync(f,'utf8'));
const spec=new Map(); for(const sku of b.skus||[]) for(const s of sku.spec||[]){if(!s.parent_id||!s.spec_id||!s.spec_name)throw Error('规格缺少 ID 或名称');const key=`${s.parent_id}:${s.spec_id}`;const existing=spec.get(key);if(existing&&existing.spec_name!==s.spec_name)throw Error('相同规格 ID 对应不同名称');spec.set(key,s)}
const props=b.goods_properties||[];const existing=props.filter(p=>Number(p.parent_spec_id)>0);if(!existing.length)throw Error('未找到规格属性原型');
const keys=new Set(spec.keys());const kept=existing.filter(p=>keys.has(`${p.parent_spec_id}:${p.spec_id}`));
if(kept.length!==spec.size||new Set(kept.map(p=>`${p.parent_spec_id}:${p.spec_id}`)).size!==spec.size)throw Error('规格缺少唯一对应属性：需进一步确定新增规格格式');
for(const p of kept){const s=spec.get(`${p.parent_spec_id}:${p.spec_id}`);if(p.value!==s.spec_name)throw Error('规格名称不一致')}
b.goods_properties=props.filter(p=>!Number(p.parent_spec_id)||keys.has(`${p.parent_spec_id}:${p.spec_id}`));
const out='artifacts/pdd-publish-http/native-spec-consistency-candidate.json';fs.writeFileSync(out,JSON.stringify(b,null,2));console.log(JSON.stringify({source:f,output:out,skuSpecs:[...spec.values()].map(s=>s.spec_name),removed:existing.filter(p=>!keys.has(`${p.parent_spec_id}:${p.spec_id}`)).map(p=>p.value),remaining:kept.map(p=>p.value),warning:'仅离线修正规格清单；旧商品描述、文本楼层及校验字段仍未处理，不得直接提交'}));
