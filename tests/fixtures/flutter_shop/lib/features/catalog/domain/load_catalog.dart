import 'product.dart';
import 'product_repository.dart';

class LoadCatalog {
  final ProductRepository repository;
  const LoadCatalog(this.repository);
  Future<List<Product>> call() => repository.list();
}
