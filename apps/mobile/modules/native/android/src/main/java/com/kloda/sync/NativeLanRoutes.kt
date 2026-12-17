package com.kloda.sync

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkAddress
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.RouteInfo
import android.os.Build
import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.NetworkInterface

/** Native-owned OS evidence; never constructed from JavaScript network claims. */
internal class NativeLanRoutes(context: Context) : AutoCloseable {
  private val manager = context.applicationContext
    .getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private val lock = Any()
  private val states = mutableMapOf<Network, State>()
  private var sequence = 0L
  private var registered = false
  private var closed = false

  private data class AddressSig(val bytes: List<Byte>, val prefix: Int, val unusable: Boolean)
  private data class RouteSig(val dst: List<Byte>, val prefix: Int, val gw: List<Byte>?, val iface: String?, val type: Int)
  private data class LinkSignature(val iface: String?, val addresses: List<AddressSig>, val routes: List<RouteSig>)

  private data class State(
    var generation: Long,
    var capabilities: NetworkCapabilities? = null,
    var capSig: String? = null,
    var links: LinkProperties? = null,
    var linkSig: LinkSignature? = null,
    var addresses: List<LinkAddress> = emptyList(),
    var blocked: Boolean = false,
  )

  private fun compareBytes(a: List<Byte>, b: List<Byte>): Int {
    val n = minOf(a.size, b.size)
    for (i in 0 until n) {
      val cmp = (a[i].toInt() and 255).compareTo(b[i].toInt() and 255)
      if (cmp != 0) return cmp
    }
    return a.size.compareTo(b.size)
  }

  private fun unusableAddressFlags(flags: Int): Boolean =
    (flags and OsConstants.IFA_F_DADFAILED) != 0 ||
      ((flags and OsConstants.IFA_F_TENTATIVE) != 0 && (flags and OsConstants.IFA_F_OPTIMISTIC) == 0)

  private fun capabilitySignature(value: NetworkCapabilities?): String? = value?.let { transport(it) }

  private fun linkSignature(value: LinkProperties?): LinkSignature? {
    if (value == null) return null
    val addrSigs = value.linkAddresses
      .map { AddressSig(it.address.address.toList(), it.prefixLength, unusableAddressFlags(it.flags)) }
      .sortedWith { a, b ->
        compareBytes(a.bytes, b.bytes)
          .takeIf { it != 0 } ?: a.prefix.compareTo(b.prefix)
          .takeIf { it != 0 } ?: a.unusable.compareTo(b.unusable)
      }
    val routeSigs = value.routes
      .map {
        RouteSig(
          it.destination.address.address.toList(),
          it.destination.prefixLength,
          it.gateway?.address?.toList(),
          it.`interface`,
          if (Build.VERSION.SDK_INT >= 33) it.type else 0,
        )
      }
      .sortedWith { a, b ->
        compareBytes(a.dst, b.dst)
          .takeIf { it != 0 } ?: a.prefix.compareTo(b.prefix)
          .takeIf { it != 0 } ?: (a.iface ?: "").compareTo(b.iface ?: "")
          .takeIf { it != 0 } ?: a.type.compareTo(b.type)
          .takeIf { it != 0 } ?: compareBytes(a.gw ?: emptyList(), b.gw ?: emptyList())
      }
    return LinkSignature(value.interfaceName, addrSigs, routeSigs)
  }

  private fun generation(): Long {
    check(sequence < Long.MAX_VALUE) { "lan_unavailable" }
    sequence += 1
    return sequence
  }

  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = synchronized(lock) {
      if (closed) return@synchronized
      states[network] = State(generation())
    }

    override fun onLost(network: Network) = synchronized(lock) {
      states.remove(network)
      Unit
    }

    override fun onCapabilitiesChanged(network: Network, value: NetworkCapabilities) = synchronized(lock) {
      val state = states[network] ?: return@synchronized
      val nextSig = capabilitySignature(value)
      state.capabilities = NetworkCapabilities(value)
      if (state.capSig != nextSig) {
        state.capSig = nextSig
        state.generation = generation()
      }
    }

    override fun onLinkPropertiesChanged(network: Network, value: LinkProperties) = synchronized(lock) {
      val state = states[network] ?: return@synchronized
      val nextSig = linkSignature(value)
      // Retain the OS callback snapshot; Kloda never mutates it.
      state.links = value
      state.addresses = value.linkAddresses.sortedWith(compareBy<LinkAddress>(
        { if (it.address is Inet4Address) 0 else 1 },
        { if ((it.flags and OsConstants.IFA_F_DEPRECATED) != 0) 1 else 0 },
        { it.address.hostAddress ?: "" },
      ))
      if (state.linkSig != nextSig) {
        state.linkSig = nextSig
        state.generation = generation()
      }
    }

    override fun onBlockedStatusChanged(network: Network, blocked: Boolean) = synchronized(lock) {
      val state = states[network] ?: return@synchronized
      if (state.blocked != blocked) {
        state.blocked = blocked
        state.generation = generation()
      }
    }
  }

  init {
    // Public type proof is API33+; older platforms receive an additional native rtnetlink proof.
    // https://developer.android.com/reference/android/net/RouteInfo#getType()
    if (Build.VERSION.SDK_INT >= 23) {
      val builder = NetworkRequest.Builder()
      if (Build.VERSION.SDK_INT >= 30) builder.clearCapabilities()
      else builder.removeCapability(NetworkCapabilities.NET_CAPABILITY_TRUSTED)
        .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)
      val request = builder
        .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
        .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build()
      manager.registerNetworkCallback(request, callback)
      registered = true
    }
  }

  /** Empty peer selects an advertised address; otherwise peer is a native-validated numeric IP. */
  fun snapshot(peer: String): String {
    if (Build.VERSION.SDK_INT < 23) return "unsupported"
    val target = if (peer.isEmpty()) null else {
      require(peer.length <= 39 && peer.all { it in "0123456789abcdefABCDEF:." }) { "lan_unavailable" }
      val family = if (peer.contains(':')) OsConstants.AF_INET6 else OsConstants.AF_INET
      Os.inet_pton(family, peer) ?: throw IllegalStateException("lan_unavailable")
    }
    return synchronized(lock) {
      check(!closed && registered) { "lan_unavailable" }
      for ((network, state) in states) {
        val capabilities = state.capabilities ?: continue
        val capSig = state.capSig ?: continue
        val links = state.links ?: continue
        val linkSig = state.linkSig ?: continue
        if (state.blocked || capabilitySignature(manager.getNetworkCapabilities(network)) != capSig
          || linkSignature(manager.getLinkProperties(network)) != linkSig) continue
        val transport = transport(capabilities) ?: continue
        val name = links.interfaceName ?: continue
        if (name.isEmpty() || name.length >= 16 || name.any { it.code !in 33..126 }) continue
        val iface = NetworkInterface.getByName(name) ?: continue
        if (iface.index <= 0 || !iface.isUp || iface.isLoopback || iface.isPointToPoint) continue
        val actualAddresses = iface.interfaceAddresses
        val routes = links.routes
        for (link in state.addresses) {
          val local = link.address
          val prefix = link.prefixLength
          if (!supported(local) || !host(local, local, prefix)) continue
          // Reject DAD-failed and non-optimistic tentative addresses; do not hard-reject
          // IFA_F_DEPRECATED (AOSP LinkAddress.getFlags() sets it dynamically from stale DHCP
          // deprecationTime while the kernel IPv4 address is live) or RFC 4429 optimistic IPv6.
          if (unusableAddressFlags(link.flags)) continue
          if (actualAddresses.none { it.address == local && it.networkPrefixLength.toInt() == prefix }) continue
          if (target != null && (!supported(target) || local == target
              || (!host(local, target, prefix)
                && !(isPrivateLan(local) && isPrivateLan(target) && local.address.size == target.address.size)))) continue
          val sameSubnet = target == null || host(local, target, prefix)
          val destination = target ?: witness(local, prefix) ?: continue
          var route: RouteInfo? = null
          var longest = -1
          var tied = false
          for (candidate in routes) {
            if (!candidate.matches(destination)) continue
            val width = candidate.destination.prefixLength
            if (width > longest) {
              route = candidate
              longest = width
              tied = false
            } else if (width == longest) { tied = true }
          }
          if (tied) continue
          val direct = route ?: continue
          if (Build.VERSION.SDK_INT >= 33 && direct.type != RouteInfo.RTN_UNICAST) continue
          // API21 gateway getter, without invoking API29 hasGateway on older platforms.
          val gateway = direct.gateway
          if (direct.`interface` != name) continue
          if (sameSubnet && ((gateway != null && !gateway.isAnyLocalAddress) || direct.destination.prefixLength == 0)) continue
          val handle = network.networkHandle
          if (handle == 0L || state.generation <= 0) continue
          return@synchronized JSONObject().put("network", handle)
            .put("generation", state.generation).put("index", iface.index).put("api", Build.VERSION.SDK_INT)
            .put("interface", name).put("local", local.hostAddress)
            .put("prefix", prefix).put("transport", transport)
            .put("routePrefix", direct.destination.prefixLength).toString()
        }
      }
      throw IllegalStateException("lan_unavailable")
    }
  }

  companion object {
    fun allowCellular(context: Context): Boolean =
      context.getSharedPreferences("kloda-sync", 0).getBoolean("allowCellularBackup", false)

    fun transport(value: NetworkCapabilities): String? {
    if (!value.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) return null
    // hasTransport safely returns false for unknown enum slots, including future non-LAN transports.
    if ((0..63).any { it != NetworkCapabilities.TRANSPORT_WIFI
        && it != NetworkCapabilities.TRANSPORT_ETHERNET && value.hasTransport(it) }) return null
    val wifi = value.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
    val ethernet = value.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    if (wifi == ethernet) return null
    return if (wifi) "wifi" else "ethernet"
  }

    fun internetTransport(value: NetworkCapabilities, allowCellular: Boolean): String? {
      transport(value)?.let { return it }
      if (!allowCellular || !value.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) return null
      if ((0..63).any { it != NetworkCapabilities.TRANSPORT_CELLULAR && value.hasTransport(it) }) return null
      return if (value.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) "cellular" else null
    }

    fun networkClass(connectivity: ConnectivityManager): String {
      val network = connectivity.activeNetwork ?: return "none"
      val caps = connectivity.getNetworkCapabilities(network) ?: return "none"
      if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) return "none"
      return when {
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
        else -> "none"
      }
    }
  }

  private fun isPrivateLan(ip: InetAddress): Boolean {
    val bytes = ip.address
    if (ip is Inet6Address) {
      return ip.scopeId == 0 && (bytes[0].toInt() and 254) == 252
    }
    if (ip !is Inet4Address) return false
    val a = bytes[0].toInt() and 255
    val b = bytes[1].toInt() and 255
    return a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168
  }

  private fun supported(ip: InetAddress): Boolean {
    val bytes = ip.address
    if (ip is Inet6Address) {
      if (ip.scopeId != 0) return false
      val first = bytes[0].toInt() and 255
      return first and 254 == 252 || first and 224 == 32
    }
    if (ip !is Inet4Address) return false
    val a = bytes[0].toInt() and 255
    val b = bytes[1].toInt() and 255
    return a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168 || a == 169 && b == 254
  }

  private fun host(local: InetAddress, peer: InetAddress, prefix: Int): Boolean {
    val own = local.address
    val other = peer.address
    if (own.size != other.size || prefix <= 0 || prefix >= own.size * 8 - 1) return false
    var nonzero = false
    var allOnes = true
    for (i in own.indices) {
      val bits = (prefix - i * 8).coerceIn(0, 8)
      val mask = (255 shl (8 - bits)) and 255
      val a = own[i].toInt() and 255
      val b = other[i].toInt() and 255
      if (a and mask != b and mask) return false
      val hostMask = mask xor 255
      if (b and hostMask != 0) nonzero = true
      if (b and hostMask != hostMask) allOnes = false
    }
    return nonzero && (local !is Inet4Address || !allOnes)
  }

  private fun witness(local: InetAddress, prefix: Int): InetAddress? {
    val bytes = local.address
    for (i in bytes.indices) {
      val bits = (prefix - i * 8).coerceIn(0, 8)
      bytes[i] = (bytes[i].toInt() and ((255 shl (8 - bits)) and 255)).toByte()
    }
    bytes[bytes.lastIndex] = (bytes.last().toInt() or 1).toByte()
    var target = InetAddress.getByAddress(bytes) // Literal bytes only, no resolver.
    if (target == local) {
      bytes[bytes.lastIndex] = (bytes.last().toInt() xor 3).toByte()
      target = InetAddress.getByAddress(bytes)
    }
    return if (host(local, target, prefix) && supported(target)) target else null
  }

  override fun close() {
    synchronized(lock) {
      closed = true
      states.clear()
      if (registered) {
        manager.unregisterNetworkCallback(callback)
        registered = false
      }
    }
  }
}
