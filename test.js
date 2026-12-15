// स्मोक टेस्ट: पूरा सफ़र शुरू से अंत तक
process.env.DB_FILE=require('os').tmpdir()+'/rathway-test-'+Date.now()+'.json';
const assert=require('assert'),srv=require('./server');
srv.listen(0,async()=>{const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'Content-Type':'application/json',...(t?{Authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json()}};
 const login=async ph=>{const o=await call('POST','/api/otp/send',{phone:ph});const v=await call('POST','/api/otp/verify',{phone:ph,otp:o.j.devOtp,name:'T'+ph.slice(-2)});assert(v.j.token);return v.j.token};
 try{
  const C=await login('9829011223'),D=await login('9413420066');
  assert.equal((await call('POST','/api/bookings',{from:'a'})).s,401);
  assert.equal((await call('POST','/api/driver/register',{name:'रामलाल',veh:'pickup',num:'RJ12GA4521'},D)).s,200);
  await call('POST','/api/driver/online',{online:true,lat:23.84,lng:73.71},D);
  const nb=await call('GET','/api/nearby?lat=23.85&lng=73.72&veh=pickup',null,C);assert.equal(nb.j.length,1);
  const b=(await call('POST','/api/bookings',{from:'डूंगरपुर',to:'सागवाड़ा',veh:'pickup',km:25,fare:1000,offer:true},C)).j;assert.equal(b.status,'search');
  assert.equal((await call('GET','/api/driver/requests',null,D)).j.length,1);
  assert.equal((await call('POST',`/api/bookings/${b.id}/counter`,{price:1200},D)).s,200);
  assert.equal((await call('POST',`/api/bookings/${b.id}/counter/accept`,{},C)).j.fare,1200);
  assert.equal((await call('POST',`/api/bookings/${b.id}/location`,{lat:23.8,lng:73.7},C)).s,409,'ग्राहक लोकेशन नहीं भेज सकता');
  assert.equal((await call('POST',`/api/bookings/${b.id}/location`,{lat:23.8,lng:73.7},D)).s,200);
  const tt=b.track?(await call('GET','/api/bookings/mine',null,C)).j[0].track.split('/t/')[1]:'';
  const tr=await call('GET','/api/track/'+tt);assert.equal(tr.j.loc.lat,23.8);assert.equal(tr.j.status,'accepted');
  await call('POST',`/api/bookings/${b.id}/start`,{},D);await call('POST',`/api/bookings/${b.id}/end`,{},D);
  assert.equal((await call('POST',`/api/bookings/${b.id}/rate`,{stars:5},C)).j.rating,5);
  assert.equal((await call('POST',`/api/bookings/${b.id}/cancel`,{},C)).s,409);
  console.log('सभी टेस्ट पास ✔');srv.close();process.exit(0)}catch(e){console.error('FAIL',e);process.exit(1)}});
