import '../../catalog/domain/product.dart';

abstract interface class CartRepository {
  Future<void> add(Product product);
  List<Product> get items;
}
