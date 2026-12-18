package com.jazbelx.speedarrow.rider
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
object SecureSessionStore {
 private const val alias="speed_arrow_rider_session_v1"
 private const val prefs="speed_arrow_session"
 private fun key():SecretKey {
  val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
  (ks.getKey(alias,null) as? SecretKey)?.let{return it}
  return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run{
   init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());generateKey()
  }
 }
 private fun subject(token:String?):String?=try{
  val payload=token?.split(".")?.getOrNull(1)?:return null
  val decoded=Base64.decode(payload,Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
  JSONObject(String(decoded,Charsets.UTF_8)).optString("sub").takeIf{it.isNotBlank()}
 }catch(_:Exception){null}

 fun save(c:Context,v:JSONObject){
  val previous=read(c)
  val oldSubject=subject(previous?.optString("access_token"))
  val newSubject=subject(v.optString("access_token"))
  // Never attribute queued GPS samples from a previous account to the next rider.
  if(oldSubject!=null&&newSubject!=null&&oldSubject!=newSubject) RiderLocationQueue(c).clear()
  val x=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.ENCRYPT_MODE,key())}
  val b=x.doFinal(v.toString().toByteArray())
  c.getSharedPreferences(prefs,0).edit().putString("s",Base64.encodeToString(x.iv+b,Base64.NO_WRAP)).apply()
 }
 fun read(c:Context):JSONObject?=try{val b=Base64.decode(c.getSharedPreferences(prefs,0).getString("s",null)?:return null,Base64.NO_WRAP);val x=Cipher.getInstance("AES/GCM/NoPadding");x.init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,b.copyOfRange(0,12)));JSONObject(String(x.doFinal(b.copyOfRange(12,b.size))))}catch(e:Exception){clear(c);null}
 fun clear(c:Context){
  c.getSharedPreferences(prefs,0).edit().remove("s").apply()
  RiderLocationQueue(c).clear()
 }
}
