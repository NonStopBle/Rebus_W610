function HeartBeatModeOnChange(){
var f=document.form_heartbeat_setting,on=f.heartbeat_en.selectedIndex==1,d=on&&f.debug_com.selectedIndex==1;
function s(i,v){var e=document.getElementById(i);e.style.visibility=v?"visible":"hidden";e.style.display=v?"":"none";}
s("DebugCom_id",on);s("HeartBeat_Direction_id",on&&!d);s("heartbdata_id",on&&!d);s("HeartBeat_Time_id",on);
document.getElementById("app_HBSTime_lan_id").innerHTML=d?"Timer Interval Modbus Polling(ms)":"Time Interval(1~65535)(s)";
}
function init_6(){
var f=document.form_heartbeat_setting,v=getCfg("heartbeat_en");
cfg2Form(f);
f.heartbeat_en.selectedIndex=v=="on"||v=="dbg"?1:0;
f.debug_com.selectedIndex=v=="dbg"?1:0;
HeartBeatModeOnChange();
}
function Cancel_6(){init_6();}
function Apply_6(){
var f=document.form_heartbeat_setting;
if(Vapply6()==false)return;
form2Cfg(f);
if(f.heartbeat_en.selectedIndex==1&&f.debug_com.selectedIndex==1)setCfg("heartbeat_en","dbg");
subForm(f,'do_cmd.html',' Application Setting',cPage);
}
