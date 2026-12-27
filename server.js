// RATHWAY backend: बिना किसी बाहरी लाइब्रेरी के (Node 18+). डेटा JSON फ़ाइल में।
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path=require('path');
const PORT=process.env.PORT||3000,SECRET=process.env.SECRET||'dev-secret-change-me';
const DEV=process.env.DEV_OTP==='1',BASE=process.env.BASE_URL||`http://localhost:${PORT}`;
const DB_FILE=process.env.DB_FILE||path.join(__dirname,'data.json'),CORS=process.env.CORS_ORIGIN||'*';
const KEYID=process.env.RAZORPAY_KEY_ID,KEYSEC=process.env.RAZORPAY_KEY_SECRET,ADMIN=process.env.ADMIN_KEY||'';
const MONGO_URI=process.env.MONGO_URI||'';
let db={users:{},bookings:[],nid:1001,locs:{}};
let mongo=null,Store=null,mongoReady=false,dirty=false,saving=false;
const save=()=>{dirty=true};
async function initDb(){
 if(MONGO_URI){
  const mongoose=require('mongoose');
  Store=mongoose.models.RathwayStore||mongoose.model('RathwayStore',new mongoose.Schema({key:{type:String,required:true,unique:true},users:{type:mongoose.Schema.Types.Mixed,default:{}},bookings:{type:Array,default:[]},nid:{type:Number,default:1001},locs:{type:mongoose.Schema.Types.Mixed,default:{}}},{timestamps:true,minimize:false}));
  await mongoose.connect(MONGO_URI,{serverSelectionTimeoutMS:10000});
  const doc=await Store.findOne({key:'main'}).lean();
  if(doc)db={users:doc.users&&typeof doc.users==='object'?doc.users:{},bookings:Array.isArray(doc.bookings)?doc.bookings:[],nid:typeof doc.nid==='number'&&doc.nid>=1001?doc.nid:1001,locs:doc.locs&&typeof doc.locs==='object'?doc.locs:{}};
  else await Store.create({key:'main',users:db.users,bookings:db.bookings,nid:db.nid,locs:db.locs});
  mongoReady=true;console.log('MongoDB जुड़ गया: users='+Object.keys(db.users).length+', bookings='+db.bookings.length);
 }else{
  try{db=JSON.parse(fs.readFileSync(DB_FILE,'utf8'))}catch(e){}
  console.warn('चेतावनी: MONGO_URI सेट नहीं है, डेटा फ़ाइल में है (Render पर restart के बाद मिट जाएगा)');
 }
}
async function flush(){if(!dirty||saving)return;
 if(MONGO_URI&&!mongoReady)return;
 saving=true;dirty=false;
 try{
  if(mongoReady)await Store.findOneAndUpdate({key:'main'},{$set:{users:db.users,bookings:db.bookings,nid:db.nid,locs:db.locs}},{upsert:true});
  else{fs.writeFileSync(DB_FILE+'.tmp',JSON.stringify(db));fs.renameSync(DB_FILE+'.tmp',DB_FILE)}
 }catch(e){console.error('save error:',e.message);dirty=true}
 finally{saving=false}}
setInterval(flush,1000).unref();['SIGINT','SIGTERM'].forEach(s=>process.on(s,async()=>{dirty=true;saving=false;await flush();process.exit(0)}));

const b64=s=>Buffer.from(s).toString('base64url'),sig=s=>crypto.createHmac('sha256',SECRET).update(s).digest('base64url');
const mkToken=p=>{const d=b64(JSON.stringify({p,exp:Date.now()+30*864e5}));return d+'.'+sig(d)};
function authPhone(req){const [d,s]=(req.headers.authorization||'').replace('Bearer ','').split('.');
 if(!d||!s||sig(d)!==s)return null;try{const o=JSON.parse(Buffer.from(d,'base64url'));return o.exp>Date.now()?o.p:null}catch(e){return null}}

async function sendOtpSms(phone,code){const e=encodeURIComponent;try{
 if(process.env.MSG91_AUTHKEY&&process.env.MSG91_TEMPLATE_ID){const r=await fetch(`https://control.msg91.com/api/v5/otp?template_id=${e(process.env.MSG91_TEMPLATE_ID)}&mobile=91${phone}&authkey=${e(process.env.MSG91_AUTHKEY)}&otp=${code}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return r.ok}
 if(process.env.FAST2SMS_KEY){const r=await fetch(`https://www.fast2sms.com/dev/bulkV2?authorization=${e(process.env.FAST2SMS_KEY)}&route=otp&variables_values=${code}&numbers=${phone}`);return r.ok}
 if(process.env.SMS_WEBHOOK){await post(process.env.SMS_WEBHOOK,{},{phone,text:`RATHWAY OTP: ${code}`});return true}
 }catch(x){console.error('sms',x.message)}return false}
async function post(url,headers,body){try{await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})}catch(e){console.error('send fail',e.message)}}
const sms=(phone,text)=>process.env.SMS_WEBHOOK?post(process.env.SMS_WEBHOOK,{},{phone,text}):console.log('[SMS]',phone,text);
function notify(phone,text){ // WhatsApp Cloud API
 if(!process.env.WA_TOKEN||!process.env.WA_PHONE_ID)return console.log('[WA]',phone,text);
 const m=process.env.WA_TEMPLATE?{type:'template',template:{name:process.env.WA_TEMPLATE,language:{code:'hi'},components:[{type:'body',parameters:[{type:'text',text}]}]}}:{type:'text',text:{body:text}};
 return post(`https://graph.facebook.com/v20.0/${process.env.WA_PHONE_ID}/messages`,{Authorization:'Bearer '+process.env.WA_TOKEN},{messaging_product:'whatsapp',to:'91'+phone,...m})}


// ---- Push notifications (web-push). VAPID keys अपने-आप बनती हैं और डेटाबेस में सुरक्षित रहती हैं ----
let webpush=null,PUSHKEYS=null;
function initPush(){
 try{webpush=require('web-push')}catch(e){console.warn('web-push नहीं मिला, नोटिफ़िकेशन बंद हैं');return}
 let k=process.env.VAPID_PUBLIC&&process.env.VAPID_PRIVATE?{pub:process.env.VAPID_PUBLIC,priv:process.env.VAPID_PRIVATE}:db.locs.vapid;
 if(!k||!k.pub||!k.priv){const g=webpush.generateVAPIDKeys();k={pub:g.publicKey,priv:g.privateKey};db.locs.vapid=k;save();console.log('नई VAPID keys बनीं')}
 PUSHKEYS=k;webpush.setVapidDetails(process.env.VAPID_SUBJECT||'mailto:rathway.app@gmail.com',k.pub,k.priv);console.log('Push चालू')}
function pushTo(phone,payload){
 if(!webpush||!PUSHKEYS)return;const u=db.users[phone];if(!u||!Array.isArray(u.push)||!u.push.length)return;
 u.push.slice().forEach(sub=>{webpush.sendNotification(sub,JSON.stringify(payload),{TTL:3600,urgency:'high'}).catch(e=>{
  if(e.statusCode===404||e.statusCode===410){u.push=u.push.filter(x=>x.endpoint!==sub.endpoint);save()}else console.error('push',e.statusCode||e.message)})})}
const RADIUS=+process.env.RADIUS_KM||0;
const away=(d,bk)=>{if(!d||d.lat==null||!bk.fromLL)return null;const x=Math.PI/180,h=Math.sin((bk.fromLL[0]-d.lat)*x/2)**2+Math.cos(d.lat*x)*Math.cos(bk.fromLL[0]*x)*Math.sin((bk.fromLL[1]-d.lng)*x/2)**2;return Math.round(12742*Math.asin(Math.sqrt(h))*10)/10};
const near=(d,bk)=>{if(!RADIUS)return true;const a=away(d,bk);return a===null||a<=RADIUS};
function pushNewBooking(bk){
 Object.keys(db.users).forEach(ph=>{const d=db.users[ph].driver;
  if(d&&d.online&&d.approved&&d.veh===bk.veh&&ph!==bk.cust&&near(d,bk))pushTo(ph,{title:'🚚 नई बुकिंग!',body:`${bk.from} से ${bk.to} · ₹${bk.fare}`,tag:'new-'+bk.id,url:'/'})})}
const send=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json','Access-Control-Allow-Origin':CORS,'Access-Control-Allow-Headers':'Content-Type,Authorization','Access-Control-Allow-Methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(o))};
const readBody=req=>new Promise((ok,no)=>{let d='';req.raw='';req.on('data',c=>{d+=c;req.raw=d;if(d.length>(req.maxBody||1e5)){no(new Error('big'));req.destroy()}});req.on('end',()=>{try{ok(d?JSON.parse(d):{})}catch(e){no(e)}})});
const otps=new Map(),hits=new Map(),sse=new Map();
const rate=(k,n,ms)=>{const now=Date.now(),a=(hits.get(k)||[]).filter(t=>now-t<ms);a.push(now);hits.set(k,a);return a.length<=n};
const pub=b=>({id:b.id,at:b.createdAt,from:b.from,to:b.to,veh:b.veh,km:b.km,fare:b.fare,offer:b.offer,share:b.share,pay:b.pay,status:b.status,driver:b.driver,counter:b.counter,rating:b.rating,paid:!!b.paid,what:b.what,fromLL:b.fromLL,toLL:b.toLL,note:b.note,date:b.date,slot:b.slot,helper:b.helper,track:`${BASE}/t/${b.tt}`,createdAt:b.createdAt,cph:phUrl(b.cust),dph:b.driver?phUrl(b.driver.phone):''});
const ll=a=>Array.isArray(a)&&a.length===2&&Math.abs(a[0])<=90&&Math.abs(a[1])<=180?[+a[0],+a[1]]:null;
const isNum=(x,max)=>typeof x==='number'&&isFinite(x)&&x>0&&x<=max;

const R=[]; const route=(m,re,fn)=>R.push([m,re,fn]);
route('POST',/^\/api\/otp\/send$/,async(q,r,_,b)=>{const p=String(b.phone||'');if(!/^[6-9]\d{9}$/.test(p))return send(r,400,{error:'सही मोबाइल नंबर डालें'});
 if(!rate('otp'+p,3,6e5))return send(r,429,{error:'बहुत बार कोशिश की, थोड़ी देर बाद करें'});
 const code=String(crypto.randomInt(1000,10000));otps.set(p,{code,exp:Date.now()+3e5,tries:0});const ok=await sendOtpSms(p,code);
 if(!ok&&!DEV){otps.delete(p);return send(r,503,{error:'SMS सेवा अभी चालू नहीं है, थोड़ी देर बाद कोशिश करें'})}send(r,200,{ok:true,...(DEV?{devOtp:code}:{})})});
route('POST',/^\/api\/otp\/verify$/,async(q,r,_,b)=>{const p=String(b.phone||''),o=otps.get(p);
 if(!o||o.exp<Date.now())return send(r,400,{error:'OTP खत्म हो गया, दोबारा भेजें'});
 if(++o.tries>5){otps.delete(p);return send(r,429,{error:'बहुत गलत कोशिशें'})}
 if(String(b.otp)!==o.code)return send(r,400,{error:'OTP गलत है'});otps.delete(p);
 const u=db.users[p]||(db.users[p]={phone:p,name:String(b.name||'').slice(0,40),driver:null,created:Date.now()});save();send(r,200,{token:mkToken(p),user:u})});
route('POST',/^\/api\/push\/sub$/,async(q,r,me,b)=>{const sub=b&&b.sub;if(!sub||typeof sub.endpoint!=='string'||!sub.keys||!sub.keys.p256dh||!sub.keys.auth)return send(r,400,{error:'सब्सक्रिप्शन गलत है'});
 const u=db.users[me];u.push=(Array.isArray(u.push)?u.push:[]).filter(x=>x.endpoint!==sub.endpoint);u.push.push({endpoint:sub.endpoint,keys:{p256dh:sub.keys.p256dh,auth:sub.keys.auth}});if(u.push.length>5)u.push=u.push.slice(-5);save();send(r,200,{ok:true})});
route('POST',/^\/api\/me$/,async(q,r,me,b)=>{db.users[me].name=String(b.name||'').slice(0,40);save();send(r,200,db.users[me])});
route('POST',/^\/api\/driver\/register$/,async(q,r,me,b)=>{const n=String(b.name||'').trim(),num=String(b.num||'').trim().toUpperCase();
 if(n.length<2||num.length<6||!b.veh)return send(r,400,{error:'नाम, गाड़ी और नंबर सही भरें'});
 db.users[me].driver={name:n,veh:String(b.veh),num,online:false,approved:process.env.AUTO_APPROVE==='1',lat:null,lng:null};save();send(r,200,db.users[me])});

// ---- ड्राइवर दस्तावेज़ (लाइसेंस, RC, सेल्फ़ी): अलग जगह सुरक्षित, मुख्य डेटा से अलग ----
const DOCS_DIR=path.join(path.dirname(DB_FILE),'docs');
async function docsPut(phone,o){const rec={...o,at:Date.now()};
 if(mongoReady)await require('mongoose').connection.collection('rathway_docs').updateOne({_id:phone},{$set:rec},{upsert:true});
 else{fs.mkdirSync(DOCS_DIR,{recursive:true});fs.writeFileSync(path.join(DOCS_DIR,phone+'.json'),JSON.stringify(rec))}}
async function docsGet(phone){
 if(mongoReady)return await require('mongoose').connection.collection('rathway_docs').findOne({_id:phone});
 try{return JSON.parse(fs.readFileSync(path.join(DOCS_DIR,phone+'.json'),'utf8'))}catch(e){return null}}
const okImg=s=>typeof s==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(s)&&s.length>2000&&s.length<450000;
route('POST',/^\/api\/driver\/docs$/,async(q,r,me,b)=>{const d=db.users[me].driver;if(!d)return send(r,403,{error:'पहले ड्राइवर रजिस्ट्रेशन करें'});
 if(!okImg(b.lic)||!okImg(b.rc)||!okImg(b.selfie))return send(r,400,{error:'तीनों फोटो (लाइसेंस, RC, सेल्फ़ी) सही से चुनें'});
 await docsPut(me,{lic:b.lic,rc:b.rc,selfie:b.selfie});d.docs=true;d.docsAt=Date.now();save();send(r,200,{ok:true})});
route('GET',/^\/api\/admin\/docs\/(\d{10})$/,async(q,r,_me,_b,_u,m)=>{if(!adm(q,r))return;const o=await docsGet(m[1]);if(!o)return send(r,404,{error:'दस्तावेज़ नहीं मिले'});send(r,200,{lic:o.lic,rc:o.rc,selfie:o.selfie,at:o.at})});
route('POST',/^\/api\/driver\/online$/,async(q,r,me,b)=>{const d=db.users[me].driver;if(!d)return send(r,403,{error:'पहले ड्राइवर रजिस्ट्रेशन करें'});
 if(b.online&&!d.docs&&process.env.REQUIRE_DOCS!=='0')return send(r,403,{error:'पहले लाइसेंस, RC और सेल्फ़ी अपलोड करें'});
 if(b.online&&!d.approved)return send(r,403,{error:'आपका रजिस्ट्रेशन जाँच में है। मंज़ूरी मिलने के बाद ही रिक्वेस्ट आएँगी'});d.online=!!b.online;if(isNum(Math.abs(b.lat)+1,200)&&isNum(Math.abs(b.lng)+1,200)){d.lat=b.lat;d.lng=b.lng;d.seen=Date.now()}save();send(r,200,d)});
route('GET',/^\/api\/nearby$/,async(q,r,me,b,u)=>{const lat=+u.searchParams.get('lat'),lng=+u.searchParams.get('lng'),v=u.searchParams.get('veh');
 const km=(a,b2,c,d)=>{const x=Math.PI/180,h=Math.sin((c-a)*x/2)**2+Math.cos(a*x)*Math.cos(c*x)*Math.sin((d-b2)*x/2)**2;return 12742*Math.asin(Math.sqrt(h))};
 const l=Object.values(db.users).filter(x=>x.driver&&x.driver.online&&x.driver.approved&&x.driver.lat!=null&&Date.now()-(x.driver.seen||0)<150000&&(!v||x.driver.veh===v)).map(x=>({name:x.driver.name,veh:x.driver.veh,km:Math.round(km(lat,lng,x.driver.lat,x.driver.lng)*10)/10,lat:Math.round(x.driver.lat*1e4)/1e4,lng:Math.round(x.driver.lng*1e4)/1e4,ago:Math.round((Date.now()-x.driver.seen)/1000)})).sort((a,b2)=>a.km-b2.km).slice(0,10);send(r,200,l)});
route('POST',/^\/api\/bookings$/,async(q,r,me,b)=>{
 if(!b.from||!b.to||!b.veh||!isNum(b.fare,200000)||!isNum(b.km||1,5000))return send(r,400,{error:'बुकिंग की जानकारी अधूरी है'});
 if(db.bookings.filter(x=>x.cust===me&&x.status==='search').length>=5)return send(r,429,{error:'पहले की बुकिंग पूरी होने दें'});
 const bk={id:db.nid++,tt:crypto.randomBytes(8).toString('hex'),cust:me,custName:db.users[me].name,from:String(b.from),to:String(b.to),veh:String(b.veh),km:b.km||0,fare:Math.round(b.fare),offer:!!b.offer,share:!!b.share,fromLL:ll(b.fromLL),toLL:ll(b.toLL),what:String(b.what||'').slice(0,60),note:String(b.note||'').slice(0,200),date:String(b.date||''),slot:String(b.slot||''),helper:!!b.helper,pay:b.pay==='online'?'online':'cash',status:'search',driver:null,counter:0,counterDrv:null,rating:0,createdAt:Date.now()};
 db.bookings.push(bk);save();pushNewBooking(bk);send(r,201,pub(bk))});
route('GET',/^\/api\/bookings\/mine$/,async(q,r,me)=>send(r,200,db.bookings.filter(x=>x.cust===me||(x.driver&&x.driver.phone===me)).reverse().map(x=>({...pub(x),cust:x.cust,custName:x.custName}))));
route('GET',/^\/api\/driver\/requests$/,async(q,r,me)=>{const d=db.users[me].driver;if(!d||!d.online||!d.approved)return send(r,200,[]);
 send(r,200,db.bookings.filter(x=>x.status==='search'&&x.veh===d.veh&&x.cust!==me&&near(d,x)).map(x=>({...pub(x),away:away(d,x),customer:x.custName||'ग्राहक',phone:x.cust})).sort((p,q)=>(p.away==null?1e9:p.away)-(q.away==null?1e9:q.away)))});
const rzp=async(p,body)=>{const r=await fetch('https://api.razorpay.com/v1/'+p,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(KEYID+':'+KEYSEC).toString('base64')},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error&&j.error.description||'पेमेंट सेवा में दिक्कत');return j};
const hmac=(sec,s)=>crypto.createHmac('sha256',sec).update(s).digest('hex'),same=(a,b)=>{a=Buffer.from(String(a));b=Buffer.from(String(b));return a.length===b.length&&crypto.timingSafeEqual(a,b)};
function markPaid(b,pid){if(b.paid)return;b.paid=true;b.payId=pid;save();if(b.driver)notify(b.driver.phone,`बुकिंग #${b.id}: ग्राहक ने ₹${b.fare} का ऑनलाइन भुगतान कर दिया।`)}
const find=(me,id,who)=>{const b=db.bookings.find(x=>x.id===+id);if(!b)return null;
 if(who==='cust'&&b.cust!==me)return null;if(who==='drv'&&!(b.driver&&b.driver.phone===me))return null;return b};
function assign(b,d){b.driver=d;b.status='accepted';b.counter=0;b.counterDrv=null;save();
 const link=`${BASE}/t/${b.tt}`,txt=`RATHWAY बुकिंग #${b.id}: ${b.from} से ${b.to}. ड्राइवर ${d.name} (${d.num}, ${d.phone}). लाइव ट्रैकिंग: ${link}`;
 pushTo(b.cust,{title:'✅ ड्राइवर मिल गया',body:`${d.name} (${d.num}) आ रहे हैं`,tag:'bk-'+b.id,url:'/'});notify(b.cust,txt);notify(d.phone,`नई बुकिंग #${b.id}: ${b.from} से ${b.to}, ग्राहक ${b.cust}. ट्रैकिंग: ${link}`)}
route('POST',/^\/api\/bookings\/(\d+)\/accept$/,async(q,r,me,_b,_u,m)=>{const d=db.users[me].driver,b=db.bookings.find(x=>x.id===+m[1]);
 if(!d)return send(r,404,{error:'ड्राइवर प्रोफ़ाइल नहीं मिली'});if(!b){console.log('accept: booking नहीं मिली',m[1],'कुल बुकिंग',db.bookings.length);return send(r,404,{error:'बुकिंग #'+m[1]+' सर्वर पर नहीं मिली, पेज रीफ़्रेश करें'})}if(!d.approved)return send(r,403,{error:'पहले रजिस्ट्रेशन की मंज़ूरी चाहिए'});if(b.cust===me)return send(r,409,{error:'अपनी बुकिंग खुद स्वीकार नहीं कर सकते'});if(b.status!=='search'||b.veh!==d.veh)return send(r,409,{error:'यह बुकिंग अब उपलब्ध नहीं'});
 assign(b,{name:d.name,num:d.num,phone:me});send(r,200,pub(b))});
route('POST',/^\/api\/bookings\/(\d+)\/counter$/,async(q,r,me,bd,_u,m)=>{const d=db.users[me].driver,b=db.bookings.find(x=>x.id===+m[1]);
 if(!d||!d.approved||!b||b.status!=='search'||b.veh!==d.veh)return send(r,409,{error:'अभी भाव नहीं भेज सकते'});if(!isNum(bd.price,200000))return send(r,400,{error:'सही भाव लिखें'});
 b.counter=Math.round(bd.price);b.counterDrv={name:d.name,num:d.num,phone:me};save();pushTo(b.cust,{title:'💰 ड्राइवर का नया भाव',body:`₹${b.counter} · ऐप में मंज़ूर करें`,tag:'bk-'+b.id,url:'/'});notify(b.cust,`RATHWAY #${b.id}: ड्राइवर ${d.name} ने ₹${b.counter} का भाव भेजा है। ऐप में मंज़ूर करें।`);send(r,200,pub(b))});
route('POST',/^\/api\/bookings\/(\d+)\/counter\/(accept|reject)$/,async(q,r,me,_b,_u,m)=>{const b=find(me,m[1],'cust');if(!b||!b.counter)return send(r,404,{error:'कोई भाव नहीं आया'});
 if(m[2]==='accept'){b.fare=b.counter;b.offer=true;assign(b,b.counterDrv)}else{b.counter=0;b.counterDrv=null;save()}send(r,200,pub(b))});
route('POST',/^\/api\/bookings\/(\d+)\/pay\/order$/,async(q,r,me,_b,_u,m)=>{const b=find(me,m[1],'cust');
 if(!KEYID||!KEYSEC)return send(r,501,{error:'ऑनलाइन पेमेंट अभी चालू नहीं है'});
 if(!b||b.pay!=='online'||b.paid||!['accepted','ontheway','done'].includes(b.status))return send(r,409,{error:'अभी भुगतान नहीं हो सकता'});
 try{const o=await rzp('orders',{amount:Math.round(b.fare*100),currency:'INR',receipt:'rw'+b.id});b.rzp=o.id;save();send(r,200,{key:KEYID,orderId:o.id,amount:Math.round(b.fare*100)})}catch(e){send(r,502,{error:e.message})}});
route('POST',/^\/api\/bookings\/(\d+)\/pay\/verify$/,async(q,r,me,bd,_u,m)=>{const b=find(me,m[1],'cust');
 if(!KEYSEC||!b||!b.rzp||bd.razorpay_order_id!==b.rzp)return send(r,400,{error:'भुगतान जाँच नहीं हो सका'});
 if(!same(hmac(KEYSEC,b.rzp+'|'+bd.razorpay_payment_id),bd.razorpay_signature))return send(r,400,{error:'भुगतान की पुष्टि नहीं हुई'});markPaid(b,bd.razorpay_payment_id);send(r,200,pub(b))});
route('POST',/^\/api\/razorpay\/webhook$/,async(q,r,_me,bd)=>{const ws=process.env.RAZORPAY_WEBHOOK_SECRET;if(!ws||!same(hmac(ws,q.raw||''),q.headers['x-razorpay-signature']||''))return send(r,400,{error:'sig'});
 const p=bd.payload&&bd.payload.payment&&bd.payload.payment.entity;if(bd.event==='payment.captured'&&p){const b=db.bookings.find(x=>x.rzp===p.order_id);if(b)markPaid(b,p.id)}send(r,200,{ok:true})});
// --- admin: ड्राइवर की मंज़ूरी
const adm=(q,r)=>{const k=q.headers['x-admin-key']||'';if(!ADMIN){send(r,503,{error:'ADMIN_KEY सेट नहीं है'});return false}if(!same(k,ADMIN)){send(r,401,{error:'गलत कुंजी'});return false}return true};
route('GET',/^\/api\/admin\/drivers$/,async(q,r)=>{if(!adm(q,r))return;send(r,200,Object.values(db.users).filter(u=>u.driver).map(u=>({phone:u.phone,...u.driver})).sort((a,b)=>a.approved-b.approved))});
route('GET',/^\/api\/admin\/overview$/,async(q,r)=>{if(!adm(q,r))return;
 const ist=Date.now()+19800000,day0=ist-(ist%864e5)-19800000,fee=(+process.env.FEE_PCT||10)/100,U=Object.values(db.users),D=U.filter(u=>u.driver),B=db.bookings,st={};
 B.forEach(b=>st[b.status]=(st[b.status]||0)+1);const done=B.filter(b=>b.status==='done'),gmv=done.reduce((a,b)=>a+b.fare,0);
 send(r,200,{users:U.length,drivers:D.length,approved:D.filter(u=>u.driver.approved).length,pending:D.filter(u=>!u.driver.approved).length,online:D.filter(u=>u.driver.online).length,
  bookings:B.length,today:B.filter(b=>b.createdAt>=day0).length,status:st,gmv,paidOnline:B.filter(b=>b.paid).reduce((a,b)=>a+b.fare,0),feePct:fee*100,commission:Math.round(gmv*fee)})});
route('GET',/^\/api\/admin\/bookings$/,async(q,r)=>{if(!adm(q,r))return;
 send(r,200,db.bookings.slice(-150).reverse().map(b=>({id:b.id,t:b.createdAt,from:b.from,to:b.to,veh:b.veh,fare:b.fare,pay:b.pay,paid:!!b.paid,status:b.status,cust:b.cust,custName:b.custName,driver:b.driver,rating:b.rating,loc:db.locs[b.id]||null,fromLL:b.fromLL,toLL:b.toLL})))});
route('GET',/^\/api\/admin\/users$/,async(q,r)=>{if(!adm(q,r))return;const cnt={};db.bookings.forEach(b=>{cnt[b.cust]=(cnt[b.cust]||0)+1});
 send(r,200,Object.values(db.users).sort((a,b)=>b.created-a.created).map(u=>({phone:u.phone,name:u.name,created:u.created,bookings:cnt[u.phone]||0,driver:u.driver||null})))});
route('POST',/^\/api\/admin\/drivers\/(\d+)\/(approve|reject)$/,async(q,r,_me,_b,_u,m)=>{if(!adm(q,r))return;const u=db.users[m[1]];if(!u||!u.driver)return send(r,404,{error:'नहीं मिला'});
 u.driver.approved=m[2]==='approve';if(!u.driver.approved)u.driver.online=false;save();if(u.driver.approved)notify(m[1],'RATHWAY: आपका ड्राइवर रजिस्ट्रेशन मंज़ूर हो गया। अब ऐप में Online होकर रिक्वेस्ट लें।');send(r,200,{ok:true})});
const step=(from,to)=>async(q,r,me,_b,_u,m)=>{const b=find(me,m[1],'drv');if(!b||b.status!==from)return send(r,409,{error:'अभी यह नहीं हो सकता'});
 b.status=to;if(to==='ontheway'){const c0=db.locs[b.id];b.startLL=c0?[c0.lat,c0.lng]:(b.fromLL||null);db.locs[b.id]={...(c0||{}),trail:[]}}save();pushTo(b.cust,{title:to==='ontheway'?'🚚 सफ़र शुरू हो गया':'🎉 सफ़र पूरा हुआ',body:`RATHWAY बुकिंग #${b.id}`,tag:'bk-'+b.id,url:'/'});notify(b.cust,to==='ontheway'?`RATHWAY #${b.id}: सफ़र शुरू हो गया।`:`RATHWAY #${b.id}: सफ़र पूरा हुआ। धन्यवाद!`);send(r,200,pub(b))};
route('POST',/^\/api\/bookings\/(\d+)\/start$/,step('accepted','ontheway'));route('POST',/^\/api\/bookings\/(\d+)\/end$/,step('ontheway','done'));
route('POST',/^\/api\/bookings\/(\d+)\/cancel$/,async(q,r,me,_b,_u,m)=>{const b=find(me,m[1],'cust')||find(me,m[1],'drv');
 if(!b||!['search','accepted'].includes(b.status))return send(r,409,{error:'अब रद्द नहीं हो सकती'});b.status='cancelled';save();if(b.driver)pushTo(b.driver.phone,{title:'❌ बुकिंग रद्द',body:`बुकिंग #${b.id} रद्द हो गई`,tag:'bk-'+b.id,url:'/'});if(b.driver)notify(b.driver.phone,`बुकिंग #${b.id} रद्द हो गई।`);send(r,200,pub(b))});
route('POST',/^\/api\/bookings\/(\d+)\/rate$/,async(q,r,me,bd,_u,m)=>{const b=find(me,m[1],'cust'),s=Math.round(+bd.stars);if(!b||b.status!=='done'||!(s>=1&&s<=5))return send(r,400,{error:'रेटिंग नहीं दे सकते'});b.rating=s;save();send(r,200,pub(b))});
route('POST',/^\/api\/bookings\/(\d+)\/location$/,async(q,r,me,bd,_u,m)=>{const b=find(me,m[1],'drv');
 if(!b||!['accepted','ontheway'].includes(b.status)||!(Math.abs(bd.lat)<=90&&Math.abs(bd.lng)<=180))return send(r,409,{error:'लोकेशन नहीं ले सकते'});
 const l={lat:+bd.lat,lng:+bd.lng,t:Date.now()};if(b.status==='ontheway'){let tr=(db.locs[b.id]&&db.locs[b.id].trail)||[];const lp=tr.length?tr[tr.length-1]:b.startLL;if(!lp||Math.hypot(lp[0]-l.lat,lp[1]-l.lng)>0.0015)tr=tr.concat([[+l.lat.toFixed(5),+l.lng.toFixed(5)]]).slice(-120);l.trail=tr}db.locs[b.id]=l;save();(sse.get(b.tt)||[]).forEach(c=>c.write(`data: ${JSON.stringify({status:b.status,loc:l})}\n\n`));send(r,200,{ok:true})});
const trackInfo=b=>({id:b.id,from:b.from,to:b.to,veh:b.veh,status:b.status,fromLL:b.fromLL,toLL:b.toLL,driver:b.driver&&{name:b.driver.name,num:b.driver.num},start:b.startLL||null,loc:db.locs[b.id]||null});
route('GET',/^\/api\/track\/(\w+)$/,async(q,r,_me,_b,_u,m)=>{const b=db.bookings.find(x=>x.tt===m[1]);b?send(r,200,trackInfo(b)):send(r,404,{error:'लिंक गलत है'})});
route('GET',/^\/api\/track\/(\w+)\/stream$/,async(q,r,_me,_b,_u,m)=>{const b=db.bookings.find(x=>x.tt===m[1]);if(!b)return send(r,404,{error:'लिंक गलत है'});
 r.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Access-Control-Allow-Origin':CORS});r.write(`data: ${JSON.stringify(trackInfo(b))}\n\n`);
 const a=sse.get(b.tt)||[];a.push(r);sse.set(b.tt,a);q.on('close',()=>sse.set(b.tt,(sse.get(b.tt)||[]).filter(x=>x!==r)))});
const PAGE=fs.readFileSync(path.join(__dirname,'track.html'),'utf8');
route('GET',/^\/t\/(\w+)$/,async(q,r)=>{r.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});r.end(PAGE)});
const phk=p=>hmac(SECRET,'ph'+p).slice(0,16),phUrl=p=>{const u=db.users[p];return u&&u.photo?`/api/photo/${p}?k=${phk(p)}`:''};
route('POST',/^\/api\/photo$/,async(q,r,me,b)=>{const im=String(b.img||'');if(!im.startsWith('data:image/jpeg;base64,')||im.length>70000||!/^[A-Za-z0-9+\/=,:;a-z-]+$/.test(im))return send(r,400,{error:'फोटो सही नहीं है'});db.users[me].photo=im;save();send(r,200,{ok:true,url:phUrl(me)})});
route('GET',/^\/api\/photo\/(\d+)$/,async(q,r,_me,_b,_u,m)=>{const k=(new URL(q.url,'http://x')).searchParams.get('k')||'';const u=db.users[m[1]];if(!u||!u.photo||!same(k,phk(m[1])))return send(r,404,{error:'नहीं मिला'});const buf=Buffer.from(u.photo.split(',')[1],'base64');r.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=300'});r.end(buf)});
const cl=()=>{db.locs.compl=db.locs.compl||[];return db.locs.compl},nt=()=>{db.locs.notes=db.locs.notes||[];return db.locs.notes};
route('POST',/^\/api\/complaint$/,async(q,r,me,b)=>{const t=String(b.text||'').trim().slice(0,600);if(t.length<3)return send(r,400,{error:'अपनी बात लिखें'});if(!rate('cp'+me,5,36e5))return send(r,429,{error:'बहुत बार भेजा, थोड़ी देर बाद करें'});const u=db.users[me];cl().push({id:Date.now(),phone:me,name:u.name||(u.driver&&u.driver.name)||'',type:String(b.type||'शिकायत').slice(0,30),text:t,t:Date.now(),done:false});if(cl().length>300)cl().splice(0,cl().length-300);save();send(r,200,{ok:true})});
route('GET',/^\/api\/notices$/,async(q,r,me)=>{const u=db.users[me];send(r,200,{list:nt().slice(-20).reverse(),support:process.env.SUPPORT_PHONE||'',verified:!!(u&&u.driver&&u.driver.approved),photo:phUrl(me)})});
route('GET',/^\/api\/admin\/complaints$/,async(q,r)=>{if(!adm(q,r))return;send(r,200,cl().slice().reverse())});
route('POST',/^\/api\/admin\/complaints\/(\d+)\/done$/,async(q,r,_me,_b,_u,m)=>{if(!adm(q,r))return;const c=cl().find(x=>String(x.id)===m[1]);if(!c)return send(r,404,{error:'नहीं मिला'});c.done=true;save();send(r,200,{ok:true})});
route('POST',/^\/api\/admin\/notice$/,async(q,r,_me,b)=>{if(!adm(q,r))return;const ti=String(b.title||'').trim().slice(0,80),bo=String(b.body||'').trim().slice(0,400);if(!ti)return send(r,400,{error:'शीर्षक लिखें'});nt().push({id:Date.now(),t:Date.now(),title:ti,body:bo});if(nt().length>100)nt().splice(0,nt().length-100);save();Object.keys(db.users).forEach(p=>{const d=db.users[p].driver;if(d&&d.approved)try{pushTo(p,{title:'📢 '+ti,body:bo,tag:'note-'+Date.now(),url:'/driver'})}catch(e){}});send(r,200,{ok:true})});
route('GET',/^\/health$/,async(q,r)=>send(r,200,{ok:true,admin:!!ADMIN,sms:!!(process.env.MSG91_AUTHKEY||process.env.FAST2SMS_KEY||process.env.SMS_WEBHOOK),pay:!!(KEYID&&KEYSEC),testOtp:DEV,db:mongoReady?'mongo':'file',push:!!PUSHKEYS,vapid:PUSHKEYS?PUSHKEYS.pub:''}));

const STATIC={'/':'index.html','/index.html':'index.html','/manifest.json':'manifest.json','/sw.js':'sw.js','/driver':'index.html','/driver-manifest.json':'driver-manifest.json','/admin':'admin.html','/icons/icon-192.png':'icon-192.png','/icons/icon-512.png':'icon-512.png'};
const MIME={html:'text/html; charset=utf-8',json:'application/json',js:'text/javascript',png:'image/png'};
Object.keys(STATIC).forEach(u=>route('GET',new RegExp('^'+u.replace(/[.\/]/g,'\\$&')+'$'),async(q,r)=>{const f=STATIC[u];try{const d=fs.readFileSync(path.join(__dirname,f));
 r.writeHead(200,{'Content-Type':MIME[f.split('.').pop()],'Cache-Control':f==='sw.js'?'no-cache':'public,max-age=300'});r.end(d)}catch(e){send(r,404,{error:'फ़ाइल नहीं मिली'})}}));
const PUBLIC=/^(\/api\/otp\/|\/api\/track\/|\/t\/|\/health|\/$|\/index\.html$|\/manifest\.json$|\/sw\.js$|\/driver$|\/driver-manifest\.json$|\/admin$|\/api\/admin\/|\/api\/razorpay\/|\/api\/photo\/|\/icons\/)/;
const server=http.createServer(async(req,res)=>{
 if(req.method==='OPTIONS')return send(res,204,{});
 const u=new URL(req.url,'http://x');
 try{for(const [m,re,fn] of R){const mm=re.exec(u.pathname);if(m!==req.method||!mm)continue;
  let me=null;if(!PUBLIC.test(u.pathname)){me=authPhone(req);if(!me||!db.users[me])return send(res,401,{error:'पहले लॉगिन करें'})}
  if(!rate('ip'+req.socket.remoteAddress,300,6e4))return send(res,429,{error:'बहुत ज़्यादा अनुरोध'});
  if(u.pathname==='/api/driver/docs')req.maxBody=1.6e6;
  const body=req.method==='POST'?await readBody(req):{};return await fn(req,res,me,body,u,mm)}
  send(res,404,{error:'रास्ता नहीं मिला: '+u.pathname})}catch(e){console.error(e);send(res,400,{error:'गलत अनुरोध'})}});
if(require.main===module&&SECRET==='dev-secret-change-me'&&!DEV){console.error('SECRET बदलना ज़रूरी है (या टेस्ट के लिए DEV_OTP=1)');process.exit(1)}
if(require.main===module)initDb().then(()=>{initPush();return server.listen(PORT,()=>console.log('RATHWAY backend चालू: '+BASE))}).catch(e=>{console.error('डेटाबेस नहीं जुड़ा:',e.message);process.exit(1)});
module.exports=server;
