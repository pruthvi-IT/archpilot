import 'package:flutter_bloc/flutter_bloc.dart';
import '../domain/load_catalog.dart';
import '../domain/product.dart';
part 'catalog_events.dart';

class CatalogBloc extends Bloc<CatalogRequested, List<Product>> {
  CatalogBloc(LoadCatalog load) : super(const []) {
    on<CatalogRequested>((event, emit) async => emit(await load()));
  }
}
