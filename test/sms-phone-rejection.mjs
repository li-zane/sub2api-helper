import fs from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';

const file=path.resolve(process.argv[2] || 'src/console-app.mjs');
const source=await fs.readFile(file,'utf8');
const names=['shouldReplaceRejectedPhone','friendlyPhoneOtpError'];
const definitions=names.map(name=>{
  const match=source.match(new RegExp(`  function ${name}\\(message\\) \\{[\\s\\S]*?\\r?\\n  \\}`));
  if(!match)throw Error(`Missing ${name}`);
  return match[0];
});
const functions=vm.runInNewContext(`${definitions.join('\n')}\n({${names.join(',')}})`);
const cases=[
  {name:'number_linked_to_suspended_account',input:'POST https://auth.openai.com/api/accounts/phone-otp/validate failed with HTTP 403: {"error":{"message":"This phone number is already linked to a suspended account. If this is an error, please contact us through our help center at help.openai.com.","type":"invalid_request_error"}}',replace:true},
  {name:'account_suspended',input:'HTTP 403: account_suspended',replace:false},
  {name:'global_throttle',input:'HTTP 429: Too many requests',replace:false},
  {name:'wrong_otp',input:'HTTP 400: Invalid verification code',replace:false},
  {name:'recently_used_number',input:'HTTP 429: This phone number was recently used. Please try again later.',replace:true},
];
let failures=0;
for(const c of cases){
  const actual=functions.shouldReplaceRejectedPhone(c.input);
  const ok=actual===c.replace;
  if(!ok)failures++;
  console.log(`${ok?'PASS':'FAIL'} ${c.name} expectedReplace=${c.replace} actualReplace=${actual}`);
  if(c.name==='number_linked_to_suspended_account')console.log(`CURRENT_MESSAGE ${functions.friendlyPhoneOtpError(c.input)}`);
}
console.log(`PHONE_REJECTION_CHECK cases=${cases.length} failed=${failures}`);
process.exitCode=failures?1:0;
