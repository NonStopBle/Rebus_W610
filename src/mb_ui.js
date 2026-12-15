var mbK,MT="INT8 INT16 INT32 INT64 UINT8 UINT16 UINT32 UINT64 FLOAT16 FLOAT32 FLOAT64".split(" "),MS=[1,2,4,8,1,2,4,8,2,4,8],MF="Coils|Discrete In|Holding|Input Reg|Write Coil|Write Reg|Write Coils|Write Regs".split("|"),MV=[1,2,3,4,5,6,15,16],MX=80;
function mbE(i){return document.getElementById(i)}
function mbO(a,v,V){for(var s="",i=0,k;i<a.length;i++){k=V?V[i]:i;s+="<option value="+k+(k==v?" selected":"")+">"+(V?(k<10?"0":"")+k+" ":"")+a[i]}return s}
function mbT(c){return c.getElementsByTagName("table")[0]}
function mbV(c){return+c.getElementsByTagName("input")[0].value}
function mbC(b){return b.parentNode.parentNode.parentNode}
function mbEn(){mbE("mbp").style.display=mbE("mm").value=="a"?"":"none"}
function mbCard(s){var c=document.createElement("div"),k="<button type=button class='b ",m=" onClick=mb";c.className="mc";
c.innerHTML="<div class=mh>Unit ID <input type=number value="+s+" onInput=mbPv()><em>"+k+"g'"+m+"Row(mbC(this))>+ Job</button> "+k+"g'"+m+"Dup(mbC(this))>Copy</button> "+k+"x'"+m+"Del(mbC(this))>Remove</button></em></div><table><tr><th width=26>Job<th>Function<th width=56>Addr<th width=40>Qty<th width=80>Type/Value<th class=ev width=60>Every ms<th width=36>Live/Once<th width=34></table>";
mbE("mbc").appendChild(c);return c}
function mbRow(c,d){var r=mbT(c).insertRow(-1),x="<td><td>",n="<input type=number onInput=mbPv() ";d=d||{f:3,a:0,n:1,t:5};
if(d.L){r.L=d.L;x+="<td colspan=5>"}
else x+="<td>"+n+"value="+d.a+"><td>"+n+"value="+d.n+"><td><td class=ev>"+n+"step=10 value="+(d.e||"")+"><td><input type=checkbox onClick=mbPv()>";
r.innerHTML=x+"<td><button type=button class='b x' onClick=mbX(this)>x</button>";
if(!d.L){r.cells[1].innerHTML="<select onChange=mbFn(this)>"+mbO(MF,d.f,MV)+"</select>";mbFc(r.cells,d)}
mbPv();return r}
function mbFc(q,d){q[4].innerHTML=d.f>4?"<input type=number onInput=mbPv() value="+(d.v||0)+">":"<select onChange=mbTy(this)>"+mbO(MT,d.t)+"</select>";q[6].firstChild.checked=!!d.l}
function mbFn(s){var q=s.parentNode.parentNode.cells,f=+s.value;mbFc(q,{f:f,t:5});if(f==5||f==6)q[3].firstChild.value=1;mbPv()}
function mbTy(s){var q=s.parentNode.parentNode.cells,n=q[3].firstChild;if(q[1].firstChild.value>2&&n.value*2<MS[s.value])n.value=Math.ceil(MS[s.value]/2);mbPv()}
function mbX(b){b=b.parentNode.parentNode;b.parentNode.removeChild(b);mbPv()}
function mbDel(c){c.parentNode.removeChild(c);mbPv()}
function mbNext(){var m=0,C=mbE("mbc").childNodes;for(var i=0;i<C.length;i++)m=Math.max(m,mbV(C[i]));return m+1}
function mbNew(){mbRow(mbCard(mbNext()))}
function mbDup(c){var o=mbCard(mbNext()),t=mbT(c);for(var i=1,r;i<t.rows.length;i++){r=t.rows[i];if(r.L||r.cells[1].firstChild.value<5)mbRow(o,{L:r.L||r})}}
function mbOut(){var o=[],k=0,d=+mbE("mbd").value,Z,C=mbE("mbc").childNodes;if(!(d>9&&d<65536))throw"Interval 10-65535 ms";
for(var i=0;i<C.length;i++){var s=mbV(C[i]),t=mbT(C[i]);if(!(s>0&&s<248))throw"Slave 1-247";
for(var j=1;j<t.rows.length;j++){var r=t.rows[j],q=r.cells,w="Slave "+s+" job "+j+": ";r.I=k;q[0].innerHTML=k++;
if(r.L){if(!r.L.parentNode||!(r.L.I<r.I))throw w+"source missing or below";q[2].innerHTML="same as job "+r.L.I;o.push("L"+r.L.I+","+s);continue}
var f=+q[1].firstChild.value,a=+q[2].firstChild.value,n=+q[3].firstChild.value,y=+q[4].firstChild.value,v=mbE("mbs").value=="n"?q[5].firstChild.value:0,l=q[6].firstChild.checked,W=f>4;
if(!(a>=0&&a<65536&&n>0&&n<(f==15?33:f==16?9:126)))throw w+"addr 0-65535, qty 1-"+(f==15?32:f==16?8:125);
if(W&&!(y>=0&&y<4294967296))throw w+"value 0-4294967295";
if(f>2&&f<5&&n*2<MS[y])throw w+MT[y]+" needs qty "+Math.ceil(MS[y]/2);
Z=[s,f,a,n,W?5:y,W&&l?0:v?Math.round(v/10):"",W?y:"",!W&&l?1:""];while(Z[Z.length-1]==="")Z.pop();o.push(Z.join(","))}}
mbK=k;if(k>64)throw"At most 64 jobs";d+=(mbE("mbb").value=="s"?"s":"")+(mbE("mbg").value=="t"?"t":"");return o.length?d+" "+o.join(";"):""+d}
function mbPv(){var v=mbE("mbv"),s;mbE("mb").className=mbE("mbs").value=="y"?"si":"";try{s=mbOut();if(s.length>MX)throw s.length+" of "+MX+" characters";v.className="pv";v.innerHTML=s;mbE("mbk").innerHTML=mbK+" / 64 jobs, "+s.length+" / "+MX+" characters";mbE("ms").innerHTML="&#9679; UNSAVED"}catch(x){v.className="pv e";v.innerHTML=x;return 0}return s}
function mbSave(){var s=mbPv(),f=document.form_modbuspoll_setting;if(s===0)return;var a=mbE("mm").value=="a";f.modbuspoll_en.value=a?"on":"off";f.Data_Transfor_Mode.value=a?0:mbE("mm").value;if(a&&s.indexOf(" ")<0){mbE("mbv").className="pv e";mbE("mbv").innerHTML="Add a job first";return}mbE("ModPollT_Time_id").value=s;form2Cfg(f);subForm(f,"do_cmd.html"," Application Setting",cPage)}
function mbInit(){var f=document.form_modbuspoll_setting,p=(getCfg("ModbusPoll_Time")||"200").split(" "),J=(p[1]||"").split(";"),R=[],c,i,x,s,l;
var q=new XMLHttpRequest();q.open("GET","fast.html",0);q.send();addCfg("Data_Transfor_Mode",0x11010200,/Mode',0x11010200,'(\d)/.exec(q.responseText)[1]);cfg2Form(f);mbE("mm").value=getCfg("modbuspoll_en")=="on"?"a":getCfg("Data_Transfor_Mode");mbE("mbc").innerHTML="";mbE("mbd").value=parseInt(p[0])||200;mbE("mbb").value=/s/.test(p[0])?"s":"b";mbE("mbg").value=/t/.test(p[0])?"t":"a";mbE("mbs").value="y";
for(i=0;i<J.length;i++){x=J[i].split(",");if(x.length<2)continue;l=x[0].charAt(0)=="L";s=+x[l?1:0];c=mbE("mbc").lastChild;if(!c||mbV(c)!=s)c=mbCard(s);
if(x[l?2:5]&&!(x[1]>4&&x[5]==0))mbE("mbs").value="n";R.push(l?mbRow(c,{L:R[+x[0].slice(1)]}):mbRow(c,{f:+x[1],a:+x[2],n:+x[3],t:+x[4],e:x[5]*10,v:+x[6],l:x[1]>4?x[5]==="0":x[7]==1}))}
mbEn();mbPv();mbE("ms").innerHTML="&#9679; SAVED"}
function init_8(){mbInit()}
function Cancel_8(){mbInit()}
function Apply_8(){mbSave()}
