package com.jazbelx.speedarrow.rider
import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
class RiderApi(private val c:Context){
 companion object{
  const val BASE="https://vznwhugakgeqxruhjldn.supabase.co"
  private const val API_KEY="sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ"
  private val sessionRefreshLock=Any()
 }
 private fun connection(path:String):HttpURLConnection=(URL(BASE+path).openConnection() as HttpURLConnection).apply{
  requestMethod="POST";connectTimeout=15000;readTimeout=20000
  setRequestProperty("apikey",API_KEY);setRequestProperty("Content-Type","application/json")
 }
 private fun call(path:String,body:JSONObject?=null,retry:Boolean=true):JSONObject{
  val s=SecureSessionStore.read(c)?:throw Exception("Inicia sesión nuevamente.")
  val x=connection(path);x.setRequestProperty("Authorization","Bearer "+s.getString("access_token"))
  if(body!=null){x.doOutput=true;x.outputStream.use{it.write(body.toString().toByteArray())}}
  val code=x.responseCode;val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: "";x.disconnect()
  if(code==401&&retry&&s.optString("refresh_token").isNotBlank()){refreshSession(s);return call(path,body,false)}
  val j=try{JSONObject(raw)}catch(e:Exception){JSONObject().put("message",raw)}
  if(code !in 200..299)throw Exception(j.optString("error",j.optString("message","HTTP "+code)))
  return j
 }
 private fun refreshSession(old:JSONObject):JSONObject = refreshStoredSession(old.optString("refresh_token"))
 fun refreshStoredSession(expectedRefreshToken:String):JSONObject = synchronized(sessionRefreshLock){
  if(expectedRefreshToken.isBlank())throw Exception("No hay un token de renovación disponible.")
  val current=SecureSessionStore.read(c)
  val currentRefresh=current?.optString("refresh_token").orEmpty()
  // A WebView token and the encrypted native token can briefly differ while
  // a previous rotation is being persisted. Try the caller's token first,
  // then the stored token as a recovery candidate; never return a possibly
  // stale session just because the two stores disagree.
  val candidates=linkedSetOf(expectedRefreshToken).apply {
   if(currentRefresh.isNotBlank()) add(currentRefresh)
  }
  var lastFailure="No se pudo renovar la sesión."
  for(refreshToken in candidates){
   try{
    val x=connection("/auth/v1/token?grant_type=refresh_token");x.doOutput=true
    x.outputStream.use{it.write(JSONObject().put("refresh_token",refreshToken).toString().toByteArray())}
    val code=x.responseCode
    val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: ""
    x.disconnect()
    val updated=try{JSONObject(raw)}catch(e:Exception){JSONObject()}
    if(code in 200..299&&updated.optString("access_token").isNotBlank()&&updated.optString("refresh_token").isNotBlank()){
     SecureSessionStore.save(c,updated)
     return@synchronized updated
    }
    lastFailure=updated.optString("msg",updated.optString("message",updated.optString("error_description","HTTP "+code)))
   }catch(error:Exception){
    lastFailure=error.message?:lastFailure
   }
  }
  throw Exception("No se pudo renovar la sesión: "+lastFailure)
 }
 fun login(email:String,password:String):JSONObject{
  val x=connection("/auth/v1/token?grant_type=password");x.doOutput=true
  x.outputStream.use{it.write(JSONObject().put("email",email).put("password",password).toString().toByteArray())}
  val code=x.responseCode;val raw=(if(code in 200..299)x.inputStream else x.errorStream)?.bufferedReader()?.use{it.readText()}?: "";x.disconnect()
  val j=try{JSONObject(raw)}catch(e:Exception){JSONObject()}
  if(code !in 200..299||j.optString("access_token").isBlank())throw Exception(j.optString("msg",j.optString("message","No se pudo iniciar sesión.")))
  SecureSessionStore.save(c,j);return j
 }
 fun registerToken(token:String)=call("/functions/v1/delivery-fcm-token",JSONObject().put("action","save").put("token",token))
 fun availability(on:Boolean)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","availability").put("status",if(on)"available" else "offline"))
 fun inbox()=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","inbox"))
 fun answer(id:String,accept:Boolean)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action",if(accept)"accept" else "reject").put("offerId",id).put("reason","Rechazada desde SPEED ARROW RIDER"))
 fun advance(id:String,next:String)=call("/functions/v1/delivery-assignment-offer",JSONObject().put("action","advance_status").put("orderId",id).put("nextStatus",next))
 fun location(lat:Double,lng:Double,acc:Float,bearing:Float?,speed:Float?)=call("/functions/v1/rider-location",JSONObject().put("latitude",lat).put("longitude",lng).put("accuracyMeters",acc.toDouble()).put("headingDegrees",bearing?.toDouble()).put("speedMetersPerSecond",speed?.toDouble()))
}