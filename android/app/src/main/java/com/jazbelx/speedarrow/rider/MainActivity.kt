package com.jazbelx.speedarrow.rider
import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.*
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.view.Gravity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.util.concurrent.Executors
class MainActivity:Activity(){
 private val pool=Executors.newSingleThreadExecutor()
 private lateinit var root:LinearLayout
 private var online=false
 private var inbox:JSONObject?=null
 private fun label(s:String,size:Float=15f)=TextView(this).apply{text=s;textSize=size;setTextColor(0xfff2f8ff.toInt());setPadding(0,8,0,8)}
 private fun btn(s:String,fn:()->Unit)=Button(this).apply{text=s;isAllCaps=true;setTextColor(0xff06172f.toInt());typeface=Typeface.DEFAULT_BOLD;backgroundTintList=ColorStateList.valueOf(0xff08c5e8.toInt());setOnClickListener{fn()}}
 private fun shell(){root=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(22,22,22,22);setBackgroundColor(0xff06172f.toInt())};val sc=ScrollView(this);sc.addView(root);setContentView(sc)}
 private fun brandHeader():LinearLayout {
  val wrap=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;gravity=Gravity.CENTER_HORIZONTAL;setPadding(0,12,0,22)}
  val word=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL;gravity=Gravity.CENTER}
  word.addView(TextView(this).apply{text="Speed";textSize=30f;setTextColor(0xffffffff.toInt());typeface=Typeface.create("sans-serif",Typeface.BOLD_ITALIC)})
  word.addView(TextView(this).apply{text="Arrow";textSize=30f;setTextColor(0xff08c5e8.toInt());typeface=Typeface.create("sans-serif",Typeface.BOLD_ITALIC)})
  wrap.addView(word)
  wrap.addView(TextView(this).apply{text="LOGÍSTICA PROFESIONAL";textSize=10f;letterSpacing=.22f;setTextColor(0xffa8c8e9.toInt());typeface=Typeface.DEFAULT_BOLD;gravity=Gravity.CENTER})
  return wrap
 }
 private fun task(work:()->String,done:(String)->Unit){pool.execute{val r=try{work()}catch(e:Exception){"!"+(e.message?:"Error")};runOnUiThread{if(r.startsWith("!"))Toast.makeText(this,r.drop(1),Toast.LENGTH_LONG).show() else done(r)}}}
 override fun onCreate(b:Bundle?){super.onCreate(b);permissions();if(SecureSessionStore.read(this)==null)login()else{home();refresh()}}
 private fun login(){shell();root.addView(brandHeader());root.addView(label("ACCESO DE REPARTIDOR",13f))
  val email=EditText(this).apply{hint="Correo electrónico";setTextColor(0xffffffff.toInt());setHintTextColor(0xff91abc9.toInt());backgroundTintList=ColorStateList.valueOf(0xff08c5e8.toInt());inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS}
  val pass=EditText(this).apply{hint="Contraseña";setTextColor(0xffffffff.toInt());setHintTextColor(0xff91abc9.toInt());backgroundTintList=ColorStateList.valueOf(0xff08c5e8.toInt());inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD}
  root.addView(email);root.addView(pass)
  root.addView(btn("INICIAR SESIÓN"){val e=email.text.toString().trim();val p=pass.text.toString();if(e.isBlank()||p.isBlank())Toast.makeText(this,"Ingresa tu correo y contraseña.",Toast.LENGTH_LONG).show()else task({RiderApi(this).login(e,p).toString()}){pass.setText("");registerFcm();home();refresh()}})
  root.addView(label("Usa tu cuenta habitual del portal SPEED ARROW. La aprobación y el vehículo habilitado se validan en el servidor.",13f))
 }
 private fun registerFcm(){FirebaseMessaging.getInstance().token.addOnCompleteListener{t->if(t.isSuccessful)pool.execute{try{RiderApi(this).registerToken(t.result)}catch(e:Exception){runOnUiThread{Toast.makeText(this,"Registro de notificaciones pendiente: "+e.message,Toast.LENGTH_LONG).show()}}}}}
 private fun home(){shell();root.addView(brandHeader());root.addView(label(if(online)"● CONECTADO" else "● DESCONECTADO",18f))
  root.addView(btn(if(online)"DESCONECTAR" else "CONECTAR"){toggle()});root.addView(btn("ACTUALIZAR OFERTAS Y ENTREGAS"){refresh()})
  root.addView(btn("CERRAR SESIÓN"){task({if(online)RiderApi(this).availability(false);stopService(Intent(this,RiderLocationService::class.java));SecureSessionStore.clear(this);"ok"}){online=false;login()}})
  val data=inbox?:return;val offers=data.optJSONArray("offers")?:org.json.JSONArray();root.addView(label("OFERTAS ("+offers.length()+")",19f))
  for(i in 0 until offers.length()){val o=offers.optJSONObject(i)?:continue;val order=o.optJSONObject("order")?:JSONObject();val card=LinearLayout(this).apply{orientation=1;setPadding(14,12,14,12);setBackgroundColor(0xff0b2344.toInt())}
   card.addView(label("Pedido "+order.optString("order_code"),18f));card.addView(label("Recoger: "+address(order.opt("pickup_address"))));card.addView(label("Entregar: "+address(order.opt("delivery_address"))))
   card.addView(btn("ACEPTAR"){answer(o.optString("offer_id"),true)});card.addView(btn("RECHAZAR"){answer(o.optString("offer_id"),false)});root.addView(card)
  }
  val active=data.optJSONArray("active_orders")?:org.json.JSONArray();root.addView(label("ENTREGAS ACTIVAS ("+active.length()+")",19f))
  for(i in 0 until active.length()){val o=active.optJSONObject(i)?:continue;val id=o.optString("id");val status=o.optString("status");val next=when(status){"accepted"->"at_pickup";"at_pickup"->"picked_up";"picked_up"->"in_transit";"in_transit"->"at_delivery";"at_delivery"->"delivered";else->null}
   root.addView(label("Pedido "+o.optString("order_code")+" · "+status,16f));root.addView(label("Destino: "+address(o.opt("delivery_address"))))
   if(next!=null)root.addView(btn("AVANZAR A "+next.uppercase()){task({RiderApi(this).advance(id,next).toString()}){refresh()}})
  }
 }
 private fun address(v:Any?):String=when(v){is JSONObject->v.optString("formatted",v.toString());is String->v;else->"No disponible"}
 private fun toggle(){val on=!online;if(on&&ContextCompat.checkSelfPermission(this,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){permissions();Toast.makeText(this,"Concede ubicación y vuelve a conectar.",Toast.LENGTH_LONG).show();return}
  task({RiderApi(this).availability(on).toString()}){online=on;if(on){ContextCompat.startForegroundService(this,Intent(this,RiderLocationService::class.java));registerFcm()}else stopService(Intent(this,RiderLocationService::class.java));home()}
 }
 private fun refresh(){task({RiderApi(this).inbox().toString()}){inbox=JSONObject(it);online=inbox?.optJSONObject("rider")?.optString("availability_status")=="available";home()}}
 private fun answer(id:String,accept:Boolean){task({RiderApi(this).answer(id,accept).toString()}){Toast.makeText(this,if(accept)"Oferta aceptada" else "Oferta rechazada",Toast.LENGTH_LONG).show();refresh()}}
 private fun permissions(){val p=mutableListOf<String>();if(ContextCompat.checkSelfPermission(this,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)p.add(Manifest.permission.ACCESS_FINE_LOCATION);if(Build.VERSION.SDK_INT>=33&&ContextCompat.checkSelfPermission(this,Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)p.add(Manifest.permission.POST_NOTIFICATIONS);if(p.isNotEmpty())ActivityCompat.requestPermissions(this,p.toTypedArray(),44)}
 override fun onNewIntent(i:Intent){super.onNewIntent(i);if(SecureSessionStore.read(this)!=null)refresh()}
 override fun onDestroy(){pool.shutdown();super.onDestroy()}
}