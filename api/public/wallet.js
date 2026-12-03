(function(){
var $=function(i){return document.getElementById(i)};
var token=localStorage.getItem('efik_token'),user=null,bal=0,txs=[],sendKey=null,mode='login',filt='all';
try{user=JSON.parse(localStorage.getItem('efik_user')||'null')}catch(e){}
var SCREENS=['auth','home','send','receive','txs','reports','me','soon'];
var NOTE={'Add Money':'Card and bank deposits go live once a payment provider is connected.','Savings':'Savings products need a licensed partner.','Support':'Support chat is coming soon.'};
function money(n){return '₦'+Number(n||0).toLocaleString('en-NG',{minimumFractionDigits:2,maximumFractionDigits:2})}
function toast(t){var e=$('toast');e.textContent=t;e.className='show';clearTimeout(toast.h);toast.h=setTimeout(function(){e.className=''},2800)}
function msg(id,t){$(id).textContent=t||''}
function show(n,tab){SCREENS.forEach(function(s){$(s).hidden=s!==n});$('nav').hidden=n==='auth';var cur=tab||(n==='me'?'me':'home');document.querySelectorAll('#nav button').forEach(function(b){b.className=b.dataset.go===cur?'on':''});window.scrollTo(0,0)}
function logout(){token=null;user=null;localStorage.removeItem('efik_token');localStorage.removeItem('efik_user');show('auth')}
async function api(path,opt){opt=opt||{};var h=Object.assign({'Content-Type':'application/json'},opt.headers||{});if(token)h.Authorization='Bearer '+token;
var r;try{r=await fetch(path,Object.assign({},opt,{headers:h}))}catch(e){throw new Error('Cannot reach the server. Check your connection.')}
var j={};try{j=await r.json()}catch(e){}
if(r.status===401&&token&&path.indexOf('/api/auth')!==0){logout();throw new Error('Session expired. Please log in.')}
if(!r.ok)throw new Error(j.error||'Request failed');return j}
function setMode(m){mode=m;$('regf').hidden=m==='login';$('btnMain').textContent=m==='login'?'Log in':'Create account';$('btnSwap').textContent=m==='login'?'Create an account':'I already have an account';$('hdr').textContent=m==='login'?'Welcome back':'Create your account';msg('authmsg')}
async function auth(kind){var email=$('email').value.trim().toLowerCase(),password=$('password').value,body={email:email,password:password};
if(!email||!password)return msg('authmsg','Enter your email and password.');
if(kind==='register'){body.firstName=$('firstName').value.trim();body.lastName=$('lastName').value.trim();body.phone=$('phone').value.trim();
if(!body.firstName||!body.lastName||!body.phone)return msg('authmsg','Fill in every field.');if(password.length<8)return msg('authmsg','Password needs at least 8 characters.')}
var b=$('btnMain');b.disabled=true;msg('authmsg');
try{var j=await api('/api/auth/'+kind,{method:'POST',body:JSON.stringify(body)});token=j.token;user=j.user;localStorage.setItem('efik_token',token);localStorage.setItem('efik_user',JSON.stringify(user));$('password').value='';await home()}
catch(e){msg('authmsg',e.message)}finally{b.disabled=false}}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e}
function row(x){var cr=x.direction==='credit',m=x.metadata||{},d=el('div','tx'),l=el('div'),title=String(x.entry_type||'').indexOf('top_up')>-1?'Top-up':(cr?'Received':'Sent'+(m.recipient?' to '+m.recipient:''));
l.append(el('b','',title),el('small','',new Date(x.created_at).toLocaleString()));d.append(l,el('span',cr?'in':'out',(cr?'+':'−')+money(x.amount)));return d}
function fill(id,list){var b=$(id);b.textContent='';if(!list.length){b.append(el('small','','No transactions yet.'));return}list.forEach(function(x){b.append(row(x))})}
function renderTxs(){document.querySelectorAll('[data-f]').forEach(function(b){b.className=b.dataset.f===filt?'on':''});
fill('txlist',txs.filter(function(x){return filt==='all'||(filt==='in'?x.direction==='credit':x.direction!=='credit')}))}
function renderBal(){var hide=localStorage.getItem('efik_hide')==='1';$('bal').textContent=hide?'₦ ****':money(bal)}
async function home(){show('home');$('uname').textContent=(user&&user.first_name)||'there';$('eid').textContent=(user&&user.account_number)||'—';
$('kyc').textContent=(user&&user.kyc_status==='verified')?'KYC Verified':'KYC Pending';renderBal();
try{var r=await Promise.all([api('/api/wallets'),api('/api/transactions')]),w=r[0],t=r[1],ws=Array.isArray(w)?w:(w.wallets||[]),n=ws.find(function(x){return x.currency==='NGN'})||ws[0];
bal=n?Number(n.available_balance!==undefined?n.available_balance:n.balance):0;txs=Array.isArray(t)?t:(t.transactions||[]);renderBal();fill('recent',txs.slice(0,5))}catch(e){toast(e.message)}}
async function send(){var to=$('to').value.trim().toLowerCase(),amt=Number($('amt').value);msg('sendmsg');
if(!/^\S+@\S+\.\S+$/.test(to))return msg('sendmsg','Enter the receiver’s EfikPay email.');
if(!(amt>0))return msg('sendmsg','Enter an amount.');if(Math.round(amt*100)/100!==amt)return msg('sendmsg','Use at most 2 decimal places.');
if(amt>bal)return msg('sendmsg','Insufficient balance.');if(!confirm('Send '+money(amt)+' to '+to+'?'))return;
sendKey=sendKey||('efik-'+(window.crypto&&crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2)));
var b=$('sendBtn');b.disabled=true;
try{await api('/api/transfers/internal',{method:'POST',headers:{'Idempotency-Key':sendKey},body:JSON.stringify({receiverEmail:to,amount:amt,currency:'NGN'})});sendKey=null;$('to').value='';$('amt').value='';toast('Sent '+money(amt));await home()}
catch(e){if(e.message==='Duplicate request'){sendKey=null;msg('sendmsg','This transfer was already submitted. Check Transactions.')}else msg('sendmsg',e.message)}finally{b.disabled=false}}
function copy(t){if(!t||t==='—')return toast('Nothing to copy yet');(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){toast('Copied')}).catch(function(){toast('Copy failed')})}
function soon(t){$('soontitle').textContent=t;$('soontext').textContent=NOTE[t]||'This feature is coming soon.';show('soon',t==='Savings'?'savings':t==='Support'?'support':'home')}
function reports(){var d=new Date(),i=0,o=0;txs.forEach(function(x){var t=new Date(x.created_at);if(t.getMonth()===d.getMonth()&&t.getFullYear()===d.getFullYear()){if(x.direction==='credit')i+=Number(x.amount);else o+=Number(x.amount)}});$('rin').textContent=money(i);$('rout').textContent=money(o);show('reports')}
async function addMoney(){
  show('addmoney');
  $('ambox').hidden=true;
  msg('ammsg','Loading...');
  try{
    var r;
    try{r=await api('/api/paystack/account')}
    catch(e){
      if(e.message==='No account number yet.')r=await api('/api/paystack/account',{method:'POST'});
      else throw e;
    }
    var a=r.account||{};
    $('ambank').textContent=a.bank_name||'-';
    $('amname').textContent=a.account_name||'-';
    $('amnum').textContent=a.account_number||'-';
    $('ambox').hidden=false;
    msg('ammsg');
  }catch(e){
    msg('ammsg',/not available/i.test(e.message)?'Bank deposits are not available yet. They open as soon as our payment partner approves EfikPay.':e.message);
  }
}
var GO={addmoney:addMoney,home:home,send:function(){msg('sendmsg');show('send')},receive:function(){$('eidbig').textContent=(user&&user.account_number)||'—';show('receive')},txs:function(){renderTxs();show('txs')},reports:reports,
me:function(){var u=user||{};$('mname').textContent=((u.first_name||'')+' '+(u.last_name||'')).trim()||'—';$('memail').textContent=u.email||'—';$('mphone').textContent=u.phone||'—';$('mid').textContent=u.account_number||'—';$('mkyc').textContent=u.kyc_status==='verified'?'Verified':'Pending';show('me')},
savings:function(){soon('Savings')},support:function(){soon('Support')}};
document.addEventListener('click',function(e){var t=e.target.closest('[data-go],[data-soon],[data-copy],[data-f]');if(!t)return;
if(t.dataset.go&&GO[t.dataset.go])GO[t.dataset.go]();else if(t.dataset.soon)soon(t.dataset.soon);else if(t.dataset.copy)copy($(t.dataset.copy).textContent);else if(t.dataset.f){filt=t.dataset.f;renderTxs()}});
$('btnMain').onclick=function(){auth(mode)};$('btnSwap').onclick=function(){setMode(mode==='login'?'register':'login')};
$('sendBtn').onclick=send;$('btnLogout').onclick=logout;
$('eye').onclick=function(){localStorage.setItem('efik_hide',localStorage.getItem('efik_hide')==='1'?'0':'1');renderBal()};
$('btnShare').onclick=function(){var id=user&&user.account_number;if(!id)return toast('Log out and back in to load your EfikPay ID');if(navigator.share)navigator.share({text:'Pay me on EfikPay. My EfikPay ID: '+id}).catch(function(){});else copy(id)};
if(token&&user)home();else{setMode('login');show('auth')}
})();
