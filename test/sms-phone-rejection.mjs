import fs from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';

const file=path.resolve(process.argv[2] || 'src/console-app.mjs');
const source=await fs.readFile(file,'utf8');
const names=['shouldReplaceRejectedPhone','friendlyPhoneError','friendlyPhoneOtpError'];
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
  {name:'suspicious_number_risk',input:"HTTP 400: We've detected suspicious behavior from phone numbers similar to yours.",replace:false},
  {name:'structured_suspicious_number_risk',input:'HTTP 400: {"message":"rejected","code":"phone_suspicious_behavior"}',replace:false},
  {name:'wrong_otp',input:'HTTP 400: Invalid verification code',replace:false},
  {name:'recently_used_number',input:'HTTP 429: This phone number was recently used. Please try again later.',replace:true},
];
let failures=0;
for(const c of cases){
  const actual=functions.shouldReplaceRejectedPhone(c.input);
  const ok=actual===c.replace;
  if(!ok)failures++;
  console.log(`${ok?'PASS':'FAIL'} ${c.name} expectedReplace=${c.replace} actualReplace=${actual}`);
  if(c.name==='suspicious_number_risk'){
    const message=functions.friendlyPhoneError(c.input);
    const stopped=/自动取号和换号已停止/.test(message);
    console.log(`${stopped?'PASS':'FAIL'} suspicious_number_message_stops_acquisition message=${message}`);
    if(!stopped)failures++;
  }
  if(c.name==='number_linked_to_suspended_account')console.log(`CURRENT_MESSAGE ${functions.friendlyPhoneOtpError(c.input)}`);
}
console.log(`PHONE_REJECTION_CHECK cases=${cases.length+1} failed=${failures}`);
process.exitCode=failures?1:0;
