/* The idle flame, drawn rather than filmed: a tall slender body with silky
   filaments inside, a pinched base, a wispy tip and sparks coming off it.
   draw(ctx, w, h, t, heat) — heat 0 = calm (idle), 1 = drawn up (connecting). */
(function(){
  var R=function(i,s){var x=Math.sin(i*127.1+s*311.7)*43758.5453;return x-Math.floor(x);};
  var N=22, RIB=[];
  for(var i=0;i<N;i++) RIB.push({
    o:(R(i,1)*2-1)*0.95, p:R(i,2)*6.28, sp:0.7+R(i,3)*0.9,
    u0:0.015+R(i,4)*0.1, u1:0.5+R(i,5)*0.55, wob:0.55+R(i,6)*0.8,
    wd:0.11+R(i,7)*0.2, br:0.5+R(i,8)*0.5
  });
  var SPK=[]; for(var i=0;i<26;i++) SPK.push({u:0.6+R(i,9)*0.6,x:(R(i,10)*2-1)*0.5,life:R(i,11),sp:0.5+R(i,12)*0.9,s:R(i,13)});

  function flame(ctx,W,H,t,heat){
    var k=W/380;
    var baseY=H*0.90, tipY=H*(0.12-0.05*heat), L=baseY-tipY, cx=W*0.5, A=W*0.36*(1+0.06*heat);
    function wid(u){ u=u<0?0:(u>1?1:u); return A*Math.pow(Math.sin(Math.PI*Math.pow(u,0.62)),1.25); }
    function cen(u,ph){ return cx + (W*0.085)*Math.sin(u*2.0+t*0.75+ph)*Math.pow(u,1.5) + (W*0.03)*Math.sin(u*5.1-t*1.3+ph); }
    function Y(u){ return baseY-u*L; }
    ctx.clearRect(0,0,W,H);
    ctx.globalCompositeOperation='lighter';


    for(var k=0;k<6;k++){
      var u=0.04+k*0.055, y=Y(u), w=wid(u)*(0.4-k*0.045);
      var cg=ctx.createRadialGradient(cen(u,0),y,0,cen(u,0),y,w*2.6);
      cg.addColorStop(0,'rgba(255,250,253,'+(0.2+heat*0.14)+')');
      cg.addColorStop(0.34,'rgba(255,95,195,'+(0.14+heat*0.1)+')');
      cg.addColorStop(1,'rgba(236,50,160,0)');
      ctx.beginPath(); ctx.ellipse(cen(u,0),y,w*1.7,w*3.2,0,0,6.3); ctx.fillStyle=cg; ctx.fill();
    }
    for(var i=0;i<N;i++){
      var r=RIB[i], n=26, Lp=[], Rp=[];
      for(var j=0;j<=n;j++){
        var u=r.u0+(j/n)*(Math.min(1.04,r.u1*(1+0.1*heat))-r.u0);
        var sway=Math.sin(u*3.1+r.p+t*r.sp*1.5)*r.wob;
        var off=r.o*(0.45+0.55*Math.sin(u*2.2+r.p))*sway;
        var x=cen(u,r.p*0.2)+off*wid(u)*0.92;
        var y=Y(u);
        var tap=Math.pow(Math.sin(Math.PI*Math.min(1,Math.max(0.001,(u-r.u0)/Math.max(0.05,r.u1-r.u0)))),0.7);
        var w=wid(u)*r.wd*tap*(0.8+0.5*heat)+0.6*k;
        Lp.push([x-w,y]); Rp.push([x+w,y]);
      }
      ctx.beginPath(); ctx.moveTo(Lp[0][0],Lp[0][1]);
      for(var j=1;j<=n;j++) ctx.lineTo(Lp[j][0],Lp[j][1]);
      for(var j=n;j>=0;j--) ctx.lineTo(Rp[j][0],Rp[j][1]);
      ctx.closePath();
      var gr=ctx.createLinearGradient(0,baseY,0,tipY);
      var a=(0.17+heat*0.16)*r.br;
      gr.addColorStop(0,'rgba(255,248,252,'+(a*1.8)+')');
      gr.addColorStop(0.2,'rgba(255,95,190,'+(a*1.65)+')');
      gr.addColorStop(0.6,'rgba(238,30,150,'+(a*1.15)+')');
      gr.addColorStop(1,'rgba(190,60,230,0)');
      ctx.fillStyle=gr; ctx.fill();
      ctx.beginPath(); ctx.moveTo(Lp[0][0],Lp[0][1]);
      for(var j=1;j<=n;j++) ctx.lineTo(Lp[j][0],Lp[j][1]);
      ctx.strokeStyle='rgba(255,'+(150+heat*60)+',215,'+(0.07+heat*0.1)*r.br+')'; ctx.lineWidth=1*k; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(Rp[0][0],Rp[0][1]);
      for(var j=1;j<=n;j++) ctx.lineTo(Rp[j][0],Rp[j][1]);
      ctx.strokeStyle='rgba(255,170,225,'+(0.05+heat*0.07)*r.br+')'; ctx.lineWidth=0.8*k; ctx.stroke();
    }


    for(var i=0;i<SPK.length;i++){
      var s=SPK[i], ph=(t*s.sp*0.33+s.life)%1;
      var u=s.u+ph*(0.55+heat*0.3);
      if(u>1.5) continue;
      var x=cen(Math.min(1,u),s.s*3)+s.x*wid(Math.min(1,u))*1.3+Math.sin(t*2+i)*W*0.015;
      var y=Y(u), a=(1-ph)*(0.5+heat*0.4)*(0.4+s.s*0.6);
      if(a<=0.02) continue;
      var r2=(1.1+s.s*1.6)*(1-ph*0.5)*k;
      var sg=ctx.createRadialGradient(x,y,0,x,y,r2*3);
      sg.addColorStop(0,'rgba(255,240,250,'+a+')');
      sg.addColorStop(1,'rgba(255,80,190,0)');
      ctx.beginPath(); ctx.arc(x,y,r2*3,0,6.3); ctx.fillStyle=sg; ctx.fill();
    }
    ctx.globalCompositeOperation='source-over';
  }
  window.drawFlame=flame;
})();
