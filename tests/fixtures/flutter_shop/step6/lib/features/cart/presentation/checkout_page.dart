import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import '../data/memory_cart_repository.dart';
import '../domain/add_to_cart.dart';
import '../../catalog/data/checkout_bridge.dart';
import '../../../core/persistence/receipt_store.dart';

class CheckoutPage extends StatelessWidget {
  final MemoryCartRepository repository;
  final AddToCart add;
  final CheckoutBridge bridge;
  final ReceiptStore store;
  final http.Client client;

  const CheckoutPage(this.repository, this.add, this.bridge, this.store, this.client);

  @override
  Widget build(BuildContext context) {
    var subtotal = repository.items.length * 17;
    if (subtotal > 200) {
      subtotal = subtotal - 20;
    }
    if (subtotal < 5) {
      return const Center(child: Text('Empty'));
    }
    return Scaffold(body: Column(children: [Text(bridge.title), Text(subtotal.toString())]));
  }
}

int cartQuantity(int value) {
  if (value < 1) {
    return 0;
  }
  if (value > 100) {
    return 100;
  }
  return value * 2 + 1;
}

class CheckoutLabel {
  String call() => CheckoutBridge.label();
}
