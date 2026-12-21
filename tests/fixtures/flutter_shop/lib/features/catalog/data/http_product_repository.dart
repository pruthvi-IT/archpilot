import 'dart:convert';
import 'package:flutter_shop/features/catalog/domain/product.dart';
import '../domain/product_repository.dart';
import '../../../shared/infrastructure/catalog_api.dart';

class HttpProductRepository implements ProductRepository {
  final CatalogApi api;
  final Uri endpoint;
  const HttpProductRepository(this.api, this.endpoint);

  @override
  Future<List<Product>> list() async => (jsonDecode(await api.fetch(endpoint)) as List)
      .map((row) => Product(row['id'] as String, row['name'] as String)).toList();
}
