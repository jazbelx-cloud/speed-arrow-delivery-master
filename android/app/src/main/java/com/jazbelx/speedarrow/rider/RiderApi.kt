package com.jazbelx.speedarrow.rider
import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
class RiderApi(private val c:Context){
 companion object{const val BASE="https://vznwhugakgeqxruhjldn.supabase.co"}
 private fun call(path:String,body:JSONObject?=null,retry:Boolean=true):JSONObject{
  val s=SecureSessionStore.read(c)?:throw Exception("Inicia sesión nuevamente.")
  val x=URL(BASE+path).openConnection() as HttpURLConnection
  x.requestMethod="POST";x.connectTimeout=15000;x.readTimeout=20000
  x.setRequestProperty("apikey",s.getString("anon_key"));x.setRequestProperty("Authorization","Bearer "+s.getString("access_token"));x.setRequestProperty("Content-Type","application/json")
  if(body!=null){x.doOutput=true;x.outputStream.use{it.write(body.toString().toByteArray())}}
  val code=x.responseCode;val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: "";x.disconnect()
  if(code==401 && retry && s.optString("refresh_token").isNotBlank()){
   refreshSession(s)
   return call(path,body,false)
  }
  val j=try{JSONObject(raw)}catch(e:Exception){JSONObject().put("message",raw)}
  if(code !in 200..299)throw Exception(j.optString("error",j.optString("message","HTTP "+code)))
  return j
 }
 private fun refreshSession(old:JSONObject){
  val x=URL(BASE+"/auth/v1/token?grant_type=refresh_token").openConnection() as HttpURLConnection
  x.requestMethod="POST";x.connectTimeout=15000;x.readTimeout=20000;x.doOutput=true
  x.setRequestProperty("apikey",old.getString("anon_key"));x.setRequestProperty("Content-Type","application/json")
  x.outputStream.use{it.write(JSONObject().put("refresh_token",old.getString("refresh_token")).toString().toByteArray())}
  val code=x.responseCode;val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: "";x.disconnect()
  val updated=try{JSONObject(raw)}catch(e:Exception){JSONObject()}
  if(code !in 200..299||updated.optString("access_token").isBlank())throw Exception("La sesión expiró. Inicia sesión nuevamente.")
  updated.put("anon_key",old.getString("anon_key"));SecureSessionStore.save(c,updated)
 }
 fun login(email:String,password:String,anon:String):JSONObject{
  val x=URL(BASE+"/auth/v1/token?grant_type=password").openConnection() as HttpURLConnection
  x.requestMethod="POST";x.connectTimeout=15000;x.readTimeout=20000;x.doOutput=true
  x.setRequestProperty("apikey",anon);x.setRequestProperty("Content-Type","application/json")
  x.outputStream.use{it.write(JSONObject().put("email",email).put("password",password).toString().toByteArray())}
  val code=x.responseCode;val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: "";x.disconnect()
  val j=try{JSONObject(raw)}catch(e:Exception){JSONObject()}
  if(code !in 200..299||j.optString("access_token").isBlank())throw Exception(j.optString("msg",j.optString("message","No se pudo iniciar sesión.")))
  j.put("anon_key",anon);SecureSessionStore.save(c,j);return j
 }
 fun registerToken(token:String)=call("/functions/v1/delivery-fcm-token",JSONObject().put("action","save").put("token",token))
 fun availability(on:Boolean)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","availability").put("status",if(on)"available" else "offline"))
 fun inbox()=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","inbox"))
 fun answer(id:String,accept:Boolean)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action",if(accept)"accept" else "reject").put("offerId",id).put("reason","Rechazada desde SPEED ARROW RIDER"))
 fun advance(id:String,next:String)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","advance_status").put("orderId",id).put("nextStatus",next))
 fun location(lat:Double,lng:Double,acc:Float,bearing:Float?,speed:Float?)=call("/functions/v1/rider-location",JSONObject().put("latitude",lat).put("longitude",lng).put("accuracyMeters",acc.toDouble()).put("headingDegrees",bearing?.toDouble()).put("speedMetersPerSecond",speed?.toDouble()))
}
