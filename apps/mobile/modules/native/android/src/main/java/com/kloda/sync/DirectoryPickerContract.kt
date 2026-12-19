package com.kloda.sync

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.providers.AppContextProvider
import java.io.Serializable

internal class DirectoryPickerContract(
  private val appContextProvider: AppContextProvider,
  private val writable: Boolean = false
) : AppContextActivityResultContract<DirectoryPickerInput, String?> {
  override fun createIntent(context: Context, input: DirectoryPickerInput): Intent =
    Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or if (writable) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
      addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        initialDocumentId(input.initialFolder, Build.VERSION.SDK_INT)?.let { docId ->
          putExtra(
            DocumentsContract.EXTRA_INITIAL_URI,
            DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", docId)
          )
        }
      }
    }

  override fun parseResult(input: DirectoryPickerInput, resultCode: Int, intent: Intent?): String? {
    if (resultCode != Activity.RESULT_OK) return null
    val uri = intent?.data ?: return null
    val required = Intent.FLAG_GRANT_READ_URI_PERMISSION or if (writable) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0
    if (intent.flags and required != required) return null
    requireNotNull(appContextProvider.appContext.reactContext).contentResolver.takePersistableUriPermission(uri, required)
    return uri.toString()
  }

  companion object {
    internal fun initialDocumentId(initialFolder: String?, sdkInt: Int): String? = when (initialFolder) {
      "documents" -> "primary:Documents"
      "whatsapp" -> if (sdkInt >= 30) "primary:Android/media/com.whatsapp/WhatsApp/Media" else "primary:WhatsApp/Media"
      "dcim" -> "primary:DCIM/Camera"
      else -> null
    }
  }
}

internal data class DirectoryPickerInput(
  val request: String = "directory",
  val initialFolder: String? = null
) : Serializable
